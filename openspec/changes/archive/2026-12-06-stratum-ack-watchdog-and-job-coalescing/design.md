# Design: Watchdog de ACK em Dois Estágios no Stratum V1, Coalescing de Jobs e Retenção de Logs (`stratum-ack-watchdog-and-job-coalescing`)

## Context

Veja [proposal.md](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/openspec/changes/stratum-ack-watchdog-and-job-coalescing/proposal.md).

Pontos verificados no código atual:
- [stratum_socket.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/components/stratum/stratum_socket.c#L148-L162) configura `SO_RCVTIMEO` (`60 s` ou `180 s`), mas [stratum_api.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/components/stratum/stratum_api.c#L184-L214) chama `esp_transport_read(transport, recv_buffer, BUFFER_SIZE - 1, TRANSPORT_TIMEOUT_MS)` (`5000 ms`) em um `while (!strstr(json_rpc_buffer, "\n"))`. Como `esp_transport_read` usa `poll/select` antes de ler, um socket silencioso retorna `0` a cada `5 s` indefinidamente sem disparar `SO_RCVTIMEO` nem `nbytes < 0`.
- [stratum_api.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/components/stratum/stratum_api.c#L46-L64) mantém `request_timings[MAX_REQUEST_IDS]` indexado por `request_id % MAX_REQUEST_IDS`, sem distinguir IDs de `mining.submit` dos de controle ou rastrear quando o share pendente mais antigo foi transmitido.
- [create_jobs_task.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/tasks/create_jobs_task.c#L94-L157) retira apenas 1 item por iteração via `queue_dequeue_timeout(&GLOBAL_STATE->stratum_queue, timeout_ms)`, gastando tempo de CPU/merkle/UART em jobs intermediários durante rajadas.
- [asic_result_task.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/tasks/asic_result_task.c#L163) chama `ESP_LOGI(TAG, "ID: %s, ASIC nr: %d ...")` para todo nonce acima do piso do chip (~`256`), gerando ~25–30 linhas/min por máquina e rotacionando o ring buffer em ~20 minutos.

## Goals / Non-Goals

**Goals:**
- Detectar buracos negros TCP assimétricos em no máximo `15 s` quando houver share aguardando ACK, usando sonda em dois estágios (`10 s` + `5 s`) para evitar reconexões em pequenos soluços de Wi-Fi.
- Garantir que `SO_RCVTIMEO` tenha equivalência real em camada de aplicação mesmo quando `esp_transport_read` retorna `0`.
- Eliminar processamento redundante de `mining.notify` em rajada mantendo segurança de memória e protocolo em `create_jobs_task`.
- Preservar horas de histórico no `log_buffer` sem perder visibilidade de shares submetidos, erros ou eventos de DVFS/VRM.

**Non-Goals:**
- Não alterar o protocolo Stratum V2 (`stratum_v2_task.c`) nesta change.
- Não mudar a fórmula do `pool_score` em si, apenas alimentá-lo mais cedo via `pool_score_record_disconnect()` quando o watchdog detectar travamento real.

## Decisions

### 1. Máquina de estados pura C para Watchdog de ACK e Inatividade RX (`stratum_ack_watchdog`)
- **Escolha**:
  - Extrair a lógica de avaliação de stall em um módulo/helpers puros C em `components/stratum/` (ex.: `StratumAckWatchdogState`) com funções testáveis no QEMU/Unity sem depender de sockets reais:
    - `last_rx_us`: atualizado em qualquer linha recebida ou bytes > 0 no RX.
    - `oldest_unacked_us` / `pending_share_count`: derivado de entradas pendentes de `mining.submit` (ou rastreador dedicado por `request_id`).
    - `probe_sent` + `probe_request_id` (`-1` quando inativo): ao atingir `(now_us - oldest_unacked_us) >= 10 s` e `(now_us - last_rx_us) >= 10 s` sem sonda enviada, o watchdog retorna ação `PROBE` (`stratum_v1_task` envia `mining.ping` com novo UID registrado apenas como `probe_request_id`, nunca via `stamp_tx()`).
    - Qualquer resposta recebida no RX (incluindo `STRATUM_RESULT` referente a `probe_request_id`, mesmo com erro `"Unknown method"` ou `"Method not found"`) limpa `probe_sent`/`probe_request_id`, atualiza `last_rx_us`, é ignorada silenciosamente pelo fluxo de setup/rejeição de shares, e prova conectividade bidirecional.
    - Se `(now_us - oldest_unacked_us) >= 15 s` e `(now_us - last_rx_us) >= 15 s` (com sonda já enviada), ou se `(now_us - last_rx_us) >= rx_idle_timeout_us` (`60 s` se `block_time_s <= 60`, `180 s` caso contrário), o watchdog retorna ação `RECONNECT`, fazendo `STRATUM_V1_receive_jsonrpc_line_ex()` (ou `stratum_v1_task.c`) encerrar o socket e registrar `pool_score_record_disconnect()`.
- **Alternativas consideradas**:
  - Usar `setsockopt(SO_RCVTIMEO)` diretamente com `recv()`: `esp_transport_read` abstrai TCP e SSL (`esp_transport_ssl`) e já usa `poll/select` com `5000 ms`, portanto operar sobre o retorno `0` de `esp_transport_read` preserva suporte transparente a TLS e evita mexer no IDF transport.
  - Abortar direto aos `15 s` sem sonda aos `10 s`: descartado pelo usuário; a sonda aos `10 s` confirma se a pool/rede está viva antes de derrubar a conexão e zerar o pipeline.

### 2. Coalescing de rajadas em `work_queue` / `create_jobs_task.c`
- **Escolha**:
  - Adicionar `void *queue_dequeue_latest_timeout(work_queue *queue, int timeout_ms, bool (*is_clean_fn)(const void *), bool *out_any_clean)` em `main/work_queue.{h,c}` (ou drenagem não-bloqueante logo após `queue_dequeue_timeout` em `create_jobs_task.c` usando helper em `work_queue.c`).
  - Se `queue->count > 0` após retirar o primeiro item `current`, enquanto houver mais itens na fila e o protocolo não tiver mudado, retirar o próximo item, acumular `any_clean |= item->clean_jobs`, liberar o item anterior via `queue->free_fn` (ou função segura para o protocolo ativo) e avançar para o último.
  - Em `create_jobs_task.c`, se `any_clean == true`, forçar o tratamento de `clean = true` mesmo que o último `mining.notify` da rajada tenha vindo com `clean_jobs = false`, garantindo que nenhum trabalho pré-bloco continue rodando.
- **Alternativas consideradas**:
  - Limpar `stratum_queue` somente dentro de `stratum_v1_task`: já existe `queue_clear` em `epoch_bump`, porém quando a pool envia múltiplos `mining.notify` com `clean_jobs = false` (atualizações de mempool/taxas em rajada após destravamento TCP), `queue_clear` não é acionado; o coalescing no consumidor cobre ambos os casos sem acoplar o produtor ao consumo.

### 3. Filtragem de logs de nonces em `asic_result_task.c`
- **Escolha**:
  - Em [asic_result_task.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/tasks/asic_result_task.c#L163), usar `ESP_LOGI` apenas quando `nonce_diff >= job_snapshot.pool_diff` e `ESP_LOGD` quando `nonce_diff < job_snapshot.pool_diff`.
  - Mantém `SYSTEM_notify_found_nonce()` e `scoreboard_add()` intactos para todo nonce.
- **Alternativas consideradas**:
  - Aumentar o tamanho do `log_buffer` em PSRAM: útil mas continuaria poluindo o download de `bitaxe-logs.txt` com milhares de linhas de nonces que nem sequer são enviados à pool.

## Risks / Trade-offs

- **[Risco] Pool SV1 não suporta `mining.ping` e fecha a conexão ou retorna erro ao recebê-lo** → **Mitigação**: Pools Stratum V1 padrão ignoram ou respondem erro JSON-RPC (`"Unknown method"`) sem fechar o socket; ao isolar `probe_request_id`, qualquer resposta JSON-RPC renova `last_rx_us` e é descartada sem penalizar `sharesRejected` nem `protocol_coordinator`. Se uma pool realmente derrubar o socket ao receber `mining.ping`, o fluxo de reconexão já era inevitável após `15 s` de silêncio e recupera imediatamente.
- **[Risco] Coalescing descartar um item enquanto ocorre troca de protocolo V1 ↔ V2** → **Mitigação**: Validar `active_protocol == current_work_protocol` antes de invocar o destrutor específico do protocolo (ou limpar com `free_fn` apenas antes de o coordenador trocar `free_fn`).

## Migration Plan

1. Implementar a lógica pura do watchdog (`StratumAckWatchdogState`) + testes Unity em `components/stratum/test/`.
2. Integrar `mining.ping` probe e timeout de RX no loop de `stratum_v1_task.c` / `stratum_api.c`.
3. Implementar coalescing em `work_queue.{h,c}` / `create_jobs_task.c` e filtro de log em `asic_result_task.c`.
4. Validar com `./tools/run_qemu_tests.sh` e `idf.py build`.
5. **Rollback**: Reverter facilmente desabilitando o disparo de sonda/aborto no loop V1; nenhuma mudança de NVS ou partição é necessária.
