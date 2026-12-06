# Proposal: Watchdog de ACK em Dois Estágios no Stratum V1, Coalescing de Jobs e Retenção de Logs (`stratum-ack-watchdog-and-job-coalescing`)

## Why

A análise dos logs em campo da Bitaxe `bitaxe-fdd0` (`192.168.1.101`, build `f95d0e0`) expôs um travamento silencioso de `58 s` na recepção TCP com `bitcoin.viabtc.io:3333`: durante esse intervalo, o ASIC continuou minerando sobre o job antigo (`6866`) e enviou `12` submissões `mining.submit` sem receber nenhum ACK, todas rejeitadas em rajada como `"Job not found"` (`197 ms` após o socket destravar e entregar 10 notificações `mining.notify` acumuladas). No código atual, `STRATUM_V1_receive_jsonrpc_line()` chama `esp_transport_read(..., 5000)` que retorna `0` em timeouts de `select()` sem jamais disparar `SO_RCVTIMEO`, mantendo o loop girando indefinidamente sem detectar ausência de ACK nem inatividade de RX; em paralelo, `create_jobs_task` processa notificações acumuladas uma a uma em vez de saltar para a mais recente, e `ASIC_result_task` emite `ESP_LOGI` para cada nonce abaixo de `pool_diff`, rotacionando o `log_buffer` de 512 KB em ~20 minutos.

## What Changes

- **Watchdog de ACK em dois estágios e timeout real de RX no Stratum V1**: rastrear em camada de aplicação o timestamp do share pendente mais antigo sem ACK (`unacked_since_us`) e o último recebimento de bytes (`last_rx_us`). Ao atingir `10 s` com share pendente sem resposta, enviar uma sonda leve (`mining.ping` com ID rastreado separadamente de `stamp_tx` para não contaminar métricas nem gerar falso erro de setup caso a pool responda `"Unknown method"`); se completar `15 s` sem qualquer resposta (ou se o silêncio total de RX exceder o limite da moeda: `60 s` para blocos rápidos `<= 60 s` e `180 s` para cadeias lentas como BTC), abortar a leitura, fechar/reconectar o socket e registrar penalidade em `pool_score` (alimentando o Smart Pool Failover).
- **Coalescing de rajadas de `mining.notify` na fila de trabalho**: quando `stratum_queue` já possuir múltiplos itens acumulados (ex.: rajada pós-recuperação de socket), drenar os intermediários liberando-os com segurança via `free_fn` e entregar a `create_jobs_task` apenas o item mais recente, preservando `clean_jobs = true` caso qualquer notificação descartada no lote tenha solicitado limpeza.
- **Higiene do `log_buffer` em `ASIC_result_task`**: rebaixar o log de nonces com `nonce_diff < job_snapshot.pool_diff` para `ESP_LOGD`, mantendo `ESP_LOGI` para shares efetivamente qualificados (`nonce_diff >= job_snapshot.pool_diff`), ampliando em várias vezes a janela histórica diagnóstica no buffer circular de 512 KB.
- **Cobertura de testes Unity**: adicionar casos de teste em `components/stratum/test/` validando a máquina de estados do watchdog em dois estágios (sonda aos `10 s`, aborto aos `15 s`, recuperação ao receber qualquer RX, timeout de inatividade RX sensível a `coin_block_time_s`, e isolamento de IDs de sonda) e a lógica de coalescing preservando `clean_jobs`.

## Capabilities

### New Capabilities
<!-- Nenhuma nova capability necessária; os comportamentos estendem capacidades existentes -->

### Modified Capabilities
- `smart-pool-scoring-and-stale-suppression`: Adicionar watchdog de ACK em dois estágios (`10 s` sonda + `15 s` reconexão) e timeout de inatividade RX em camada de aplicação alinhado ao `coin_block_time_s` quando `esp_transport_read` retorna `0`.
- `job-pipeline-concurrency`: Adicionar coalescing de rajadas de notificações em `stratum_queue` / `create_jobs_task` preservando `clean_jobs = true` e `job_epoch`.
- `stratum-and-console-log-resilience`: Restringir logs `ESP_LOGI` de nonces em `ASIC_result_task` a shares que atingem `pool_diff`, emitindo nonces internos apenas em `ESP_LOGD`.

## Impact

- **Stratum & Fila (`components/stratum/`, `main/`)**: `components/stratum/include/stratum_api.h`, `components/stratum/stratum_api.c`, `components/stratum/test/`, `main/work_queue.{h,c}`, `main/tasks/stratum_v1_task.c`, `main/tasks/create_jobs_task.c`, `main/tasks/asic_result_task.c`.
- **Contratos externos**: nenhuma alteração em `openapi.yaml`, NVS ou Axe-OS nesta change.
