# Tasks: Watchdog de ACK em Dois Estágios no Stratum V1, Coalescing de Jobs e Retenção de Logs (`stratum-ack-watchdog-and-job-coalescing`)

## 1. Watchdog de ACK e Timeout de Inatividade RX em `components/stratum`

- [x] 1.1 Implementar o estado puro C de monitoramento de ACK/RX (`StratumAckWatchdogState`: `oldest_unacked_us`, `last_rx_us`, `probe_sent`, `probe_request_id`, limites `10 s` / `15 s` e teto de inatividade RX sensível a `coin_block_time_s`: `60 s` vs `180 s`) em `components/stratum/include/stratum_api.h` e `components/stratum/stratum_api.c` (ou helper dedicado registrado em `components/stratum/CMakeLists.txt`), verificando compilação do componente.
- [x] 1.2 Adicionar testes Unity em `components/stratum/test/` cobrindo sonda aos `10 s`, aborto/reconexão aos `15 s`, reset ao receber resposta de sonda (incluindo erro JSON-RPC `"Unknown method"` sem contaminar `sharesRejected` ou setup), e timeout RX sem shares pendentes (`60 s` vs `180 s`), validando aprovação via `./tools/run_qemu_tests.sh`.

## 2. Integração do Watchdog no Loop de Leitura Stratum V1

- [x] 2.1 Atualizar `STRATUM_V1_receive_jsonrpc_line()` (ou variante `STRATUM_V1_receive_jsonrpc_line_ex()`) em `components/stratum/stratum_api.c` e o loop de recepção em `main/tasks/stratum_v1_task.c` para avaliar o watchdog quando `esp_transport_read` retornar `0`, enviar `mining.ping` aos `10 s` com `probe_request_id` isolado de `stamp_tx()`, ignorar com segurança a resposta do `probe_request_id` e encerrar/reconectar aos `15 s` (ou timeout RX) registrando `pool_score_record_disconnect()`, verificando com `idf.py build`.

## 3. Coalescing de Notificações e Higiene do `log_buffer`

- [x] 3.1 Implementar drenagem/coalescing de rajadas em `main/work_queue.{h,c}` e `main/tasks/create_jobs_task.c` para saltar para o item mais recente já presente em `stratum_queue`, liberando intermediários via `free_fn` com segurança de troca de protocolo e preservando `clean_jobs = true` se qualquer item coalescido tiver solicitado limpeza, validando com teste unitário/compilação em `./tools/run_qemu_tests.sh`.
- [x] 3.2 Atualizar `main/tasks/asic_result_task.c` para emitir `ESP_LOGI` apenas quando `nonce_diff >= job_snapshot.pool_diff` e `ESP_LOGD` para nonces abaixo de `pool_diff`, verificando compilação limpa com `idf.py build`.

## 4. Verificação Integrada

- [x] 4.1 Executar a suíte completa (`./tools/run_qemu_tests.sh` e `idf.py build`) confirmando zero regressões e comportamento esperado do watchdog e coalescing.

## Workflow follow-up

- Após validar em hardware (monitorando estabilidade e ausência de rajadas `"Job not found"` na `bitaxe-fdd0`), arquivar via `/openspec-archive-change stratum-ack-watchdog-and-job-coalescing`.
