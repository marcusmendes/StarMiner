# Tasks: Operações de Frota no Swarm 2.0, Diagnóstico de Coredump e Hardening HTTP/Axe-OS (`axeos-swarm-fleet-ops-and-http-hardening`)

## 1. Hardening HTTP, Default PSRAM de Telemetria e API de Coredump (`main/`)

- [x] 1.1 Corrigir `PATCH_update_settings()` (liberar `cJSON *response` em todos os caminhos), aumentar `max_uri_handlers` para `32`, adicionar `set_cors_headers(req)` + limpeza (`esp_ota_abort` / `is_firmware_update = false`) em `POST_OTA_update` e `POST_WWW_update`, e restringir `start_dns_server()` ao modo SoftAP em `main/http_server/http_server.c`, verificando compilação via `idf.py build`.
- [x] 1.2 Definir padrão `statsFrequency = 10` s quando `esp_psram_is_initialized()` estiver ativo (`main/nvs_config.c` / `main/tasks/statistics_task.c`), armazenar resumo do coredump no boot (`main/main.c` -> `main/global_state.h`), expor `coredumpPresent` e `coredumpSummary` em `main/http_server/system_api_json.c` e registrar `POST /api/system/coredump/clear` em `main/http_server/http_server.c`, verificando compilação via `idf.py build`.

## 2. Contrato OpenAPI e `SystemApiService` (`main/http_server/`)

- [x] 2.1 Atualizar `main/http_server/openapi.yaml` com `coredumpPresent`, `coredumpSummary` e `/api/system/coredump/clear`, executar `npm run generate:api` em `main/http_server/axe-os`, atualizar os mocks em `src/app/services/system.service.ts` e generalizar `performOTAUpdate(file, uri)` / `performWWWOTAUpdate(file, uri)` + `clearCoredump(uri)` para suportar peers remotos, verificando `npm run build`.

## 3. Correções da Home, Aba `System` e Swarm 2.0 (`axe-os`)

- [x] 3.1 Atualizar `home.component.{html,ts,spec.ts}` para desabilitar `AddressPipe` e ocultar a linha `Fee / Share` quando `coinUserIsAddress === 0 || coinTicker === 'SHA256'`, além de exibir aviso amigável no card do gráfico quando `statsFrequency === 0`, validando os novos casos em `home.component.spec.ts` via `npm run test:ci`.
- [x] 3.2 Atualizar `system.component.{ts,html,spec.ts}` para exibir o status/resumo de `Stored Coredump` e o botão **Clear Coredump** conectado a `POST /api/system/coredump/clear`, validando os testes em `system.component.spec.ts` via `npm run test:ci`.
- [x] 3.3 Atualizar `swarm.component.{ts,html,scss,spec.ts}` implementando **Sync Settings to Fleet** (grupos seletivos Pool/DVFS/Fan, preservação de `hostname` e opção de sufixo de worker `.<hostname>` vs preservar sufixo), **Fleet OTA Update** sequencial (`www.bin` antes de `esp-miner.bin`, peers remotos primeiro e host local por último) e ajustes responsivos na tabela Swarm, validando os specs Jasmine via `npm run test:ci`.

## 4. Verificação Integrada

- [x] 4.1 Executar `./tools/run_qemu_tests.sh`, `npm run test:ci` em `main/http_server/axe-os` e `idf.py build` confirmando zero regressões e tamanho de imagem compatível com as partições existentes.

## Workflow follow-up

- Após o primeiro flash local em `.102`/`.103` (necessário uma vez para que recebam suporte CORS em `/OTA` e `/OTAWWW`) e validação do Swarm 2.0 + limpeza de coredump na `.103`, arquivar via `/openspec-archive-change axeos-swarm-fleet-ops-and-http-hardening`.
