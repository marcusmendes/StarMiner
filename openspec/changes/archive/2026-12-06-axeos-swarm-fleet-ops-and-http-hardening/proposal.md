# Proposal: Operações de Frota no Swarm 2.0, Diagnóstico de Coredump e Hardening HTTP/Axe-OS (`axeos-swarm-fleet-ops-and-http-hardening`)

## Why

A inspeção ao vivo das três Bitaxes (`192.168.1.101`–`.103`) e do código em `main/http_server/` revelou cinco atritos críticos de operação e estabilidade: (1) `PATCH /api/system` vaza `cJSON *response` em todo salvamento sem troca de hostname, `max_uri_handlers = 25` já está em `23/25`, `start_dns_server()` roda mesmo fora do SoftAP e `POST /api/system/OTA` / `/api/system/OTAWWW` não emitem cabeçalhos CORS nem fazem limpeza completa em erros; (2) na Home do Axe-OS, usuários de pool por conta (`coinUserIsAddress === 0`, como `mendesxx.Bitaxe` na ViaBTC) continuam sofrendo quebra visual de `AddressPipe` (`mend esxx.Bitaxe`) e alerta vermelho `Share 0%`; (3) o padrão `statsFrequency = 0` deixa o gráfico da Home vazio apesar de haver ~`7.5 MB` livres em PSRAM; (4) o coredump antigo armazenado na Flash da `.103` aparece apenas no log de boot e não possui visibilidade nem limpeza na UI; e (5) gerenciar 3 Bitaxes uma a uma causou divergência de configurações (`Manual` vs `Adaptive`, `525` vs `625 MHz`, `factory` vs `ota_1`, worker duplicado `mendesxx.Bitaxe`) e exige repetir manualmente uploads de firmware e interface.

## What Changes

- **Hardening do Servidor HTTP (`http_server.c`)**: liberar `cJSON *response` em todos os caminhos de `PATCH /api/system`, elevar `max_uri_handlers` para `32`, adicionar `set_cors_headers(req)` e limpeza segura de estado (`esp_ota_abort()` / `is_firmware_update = false`) em `POST_OTA_update` e `POST_WWW_update`, e iniciar `start_dns_server()` apenas quando o SoftAP estiver ativo.
- **Telemetria padrão com PSRAM e correções do card Pool na Home**: definir padrão `statsFrequency = 10` s quando PSRAM estiver disponível (`nvs_config.c` / `statistics_task.c`), além de atalho na Home caso o usuário zere explicitamente; em `HomeComponent`, ignorar `AddressPipe` e ocultar a linha `Fee / Share` quando `info.coinUserIsAddress === 0 || info.coinTicker === 'SHA256'`.
- **Visibilidade e limpeza de Coredump via API e aba `System`**: armazenar em `GlobalState` o resumo do coredump lido no boot (`main.c`), expor `coredumpPresent` e `coredumpSummary` em `GET /api/system/info` (`system_api_json.c`, `openapi.yaml`, `system.service.ts`), adicionar `POST /api/system/coredump/clear` executando `esp_core_dump_image_erase()`, e exibir status + botão **Clear Coredump** na aba `SystemComponent`.
- **Swarm 2.0 — Sync Settings, Fleet OTA Seguro e Responsividade**:
  - **Sync Settings to Fleet**: modal em `SwarmComponent` permitindo copiar seletivamente grupos de configuração (**Pool / Fallback / SmartFailover**, **DVFS / Clock / Overclock**, **Fan / Temp Target**) da máquina atual para os peers selecionados, preservando sempre o `hostname` de cada peer e oferecendo preservação do sufixo de worker individual ou geração automática `.<peer-hostname>`.
  - **Fleet OTA Update**: modal em `SwarmComponent` para selecionar `www.bin` e/ou `esp-miner.bin` uma única vez e aplicá-los sequencialmente (`www.bin` antes de `esp-miner.bin`) primeiro nos peers remotos e **por último no host local** da aba, com barra de progresso e status por dispositivo.
  - **Responsividade da Tabela Swarm**: evitar que a coluna `Version` e os botões de ação fiquem cortados fora da tela em viewports médios (`~987 px`).

## Capabilities

### New Capabilities
- `swarm-fleet-operations`: Sincronização seletiva de configurações para frota com preservação de hostname/sufixo de worker, atualização Fleet OTA sequencial segura (peers antes do host local) e apresentação responsiva da tabela Swarm.

### Modified Capabilities
- `axeos-telemetry-and-dvfs-api`: Hardening HTTP (`PATCH /api/system` leak-free, `max_uri_handlers = 32`, CORS/abort em OTA/OTAWWW, DNS condicional ao SoftAP), `statsFrequency = 10 s` padrão com PSRAM, formatação account-mode do card Pool e campos/endpoints de coredump em OpenAPI + `system.service.ts`.
- `flash-coredump-diagnostics`: Exposição estruturada do resumo de coredump via `GET /api/system/info` e limpeza explícita da partição `coredump` via `POST /api/system/coredump/clear` e aba `System`.

## Impact

- **Backend C (`main/`)**: `main.c`, `global_state.h`, `nvs_config.c`, `http_server/http_server.c`, `http_server/system_api_json.c`.
- **OpenAPI & Axe-OS (`main/http_server/`)**: `openapi.yaml` (`npm run generate:api`), `axe-os/src/app/services/system.service.ts`, `home.component.{ts,html,spec.ts}`, `system.component.{ts,html,spec.ts}`, `swarm.component.{ts,html,scss,spec.ts}`.
