# Design: Operações de Frota no Swarm 2.0, Diagnóstico de Coredump e Hardening HTTP/Axe-OS (`axeos-swarm-fleet-ops-and-http-hardening`)

## Context

Veja [proposal.md](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/openspec/changes/axeos-swarm-fleet-ops-and-http-hardening/proposal.md).

Pontos verificados no código atual:
- [http_server.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/http_server/http_server.c#L855-L874): `PATCH_update_settings()` cria `cJSON *response = cJSON_CreateObject()` antes de `if (redirect_url)` e não chama `cJSON_Delete(response)` no `else`.
- [http_server.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/http_server/http_server.c#L1477): `config.max_uri_handlers = 25` já possui ~`23` rotas registradas; `POST_OTA_update` e `POST_WWW_update` ([http_server.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/http_server/http_server.c#L1281-L1410)) não chamam `set_cors_headers(req)` e `POST_OTA_update` não aborta `ota_handle` / reseta `is_firmware_update` em erro de recepção/validação.
- [http_server.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/http_server/http_server.c#L1691-L1693): `start_dns_server()` roda incondicionalmente em `start_rest_server()`, mesmo quando o dispositivo está em STA normal (`ap_enabled == false`).
- [home.component.html](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/http_server/axe-os/src/app/components/home/home.component.html#L454-L486): ainda aplica `| address` em `activePoolUserAddressPart` e mostra `Share` (`0%`) em vermelho mesmo quando `info.coinUserIsAddress === 0`.
- [nvs_config.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/nvs_config.c#L102): `NVS_CONFIG_STATISTICS_FREQUENCY` tem default implícito `0`.
- [main.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/main.c#L71-L130): `log_stored_coredump_summary()` apenas registra no log, sem guardar em `GlobalState` nem expor limpeza via HTTP.

## Goals / Non-Goals

**Goals:**
- Eliminar vazamento de memória e bloqueios de CORS que impedem automação LAN de OTA e configuração em frota.
- Tornar o card Pool da Home limpo para pools por conta (como ViaBTC) e ativar histórico do gráfico por padrão quando houver PSRAM.
- Permitir inspeção e limpeza do coredump na Flash diretamente pela aba `System`.
- Permitir sincronizar configurações e aplicar OTA nas 3 Bitaxes a partir de uma única aba `Swarm`, com segurança para não derrubar o host local antes dos peers.

**Non-Goals:**
- Não exigir servidor proxy ou backend externo para o Swarm: todas as chamadas seguem browser-to-device na LAN privada protegida por `is_network_allowed()`.
- Não implementar download automático de binários do GitHub no ESP32 (o usuário fornece os arquivos locais `www.bin` / `esp-miner.bin` no browser).

## Decisions

### 1. Hardening de `http_server.c` e DNS Condicional
- **Escolha**:
  - Mover `cJSON *response = cJSON_CreateObject()` em `PATCH_update_settings()` para dentro de `if (redirect_url)` (ou garantir `cJSON_Delete(response)` no `else`).
  - Aumentar `config.max_uri_handlers = 32`.
  - Em `POST_OTA_update` e `POST_WWW_update`: chamar `set_cors_headers(req)` logo após `is_network_allowed(req)`, resetar `GLOBAL_STATE->SYSTEM_MODULE.is_firmware_update = false` em todos os retornos de erro, e chamar `esp_ota_abort(ota_handle)` quando `recv_len <= 0` ou `esp_ota_end`/`set_boot_partition` falharem.
  - Em `start_rest_server()`, iniciar `start_dns_server()` apenas quando `GLOBAL_STATE->SYSTEM_MODULE.ap_enabled` estiver ativo (ou mediante hook ao ligar SoftAP em `connect.c`).

### 2. `statsFrequency` Padrão em PSRAM e Home Card Account-Mode
- **Escolha**:
  - Em `nvs_config.c` / `statistics_task.c`: inicializar `statsFrequency` padrão como `10` segundos quando `esp_psram_is_initialized()` for verdadeiro (mantendo `0` como valor válido caso o usuário desative explicitamente na UI).
  - Em `home.component.html`: aplicar `| address` apenas quando `info.coinUserIsAddress !== 0 && info.coinTicker !== 'SHA256'`, e condicionar o bloco `Fee / Share` a `(info.coinbaseOutputs?.length ?? 0) > 0 && info.coinUserIsAddress !== 0 && info.coinTicker !== 'SHA256'`.

### 3. Coredump Summary em `GlobalState`, API e `SystemComponent`
- **Escolha**:
  - Adicionar em `SystemModule` (`global_state.h`): `bool coredump_present;` e `char coredump_summary[256];`.
  - Preencher em `log_stored_coredump_summary()` (`main/main.c`) durante o boot.
  - Expor `coredumpPresent` e `coredumpSummary` em `system_api_add_config()` (`system_api_json.c`), `openapi.yaml` e `system.service.ts` mocks.
  - Registrar `POST /api/system/coredump/clear` em `http_server.c` (com `is_network_allowed` e `set_cors_headers`) chamando `esp_core_dump_image_erase()`, zerando `coredump_present = false` / `coredump_summary[0] = '\0'`, e retornando JSON `{ "cleared": true, "message": "..." }`.
  - Em `SystemComponent`, exibir linha `Stored Coredump` quando presente (com tooltip do resumo) e botão `Clear Coredump`.

### 4. Swarm 2.0: Sync Settings & Fleet OTA Seguro (`SwarmComponent` + `SystemApiService`)
- **Escolha**:
  - Generalizar `performOTAUpdate(file, uri = '')` e `performWWWOTAUpdate(file, uri = '')` em `system.service.ts` usando `${uri}/api/system/OTA` e `${uri}/api/system/OTAWWW` para reutilizar o mesmo serviço tanto na aba `Update` quanto no `Swarm`.
  - **Sync Settings to Fleet**:
    - Usuário escolhe grupos:
      - *Pool & Failover*: `stratumURL`, `stratumPort`, `stratumUser`, `stratumPassword` (se preenchido), `stratumSuggestedDifficulty`, `stratumExtranonceSubscribe`, `stratumTLS`, `stratumProtocol`, `stratumCoinProfile`, `stratumDecodeCoinbase`, `stratumSmartFailover`, e equivalentes `fallbackStratum*`.
      - *DVFS & Clock*: `dvfsProfile`, `frequency`, `coreVoltage`, `overclockEnabled`.
      - *Fan & Thermal*: `autofanspeed`, `temptarget`, `minFanSpeed`, `manualFanSpeed`.
    - Regra de Worker Suffix: extrair base antes do primeiro `.` no `stratumUser`/`fallbackStratumUser` da origem (`base`) e oferecer 2 modos: (a) **Auto-suffix por hostname** (`<base>.<peer-hostname>`), (b) **Preservar sufixo atual de cada peer**. Nunca enviar `hostname` no payload para não sobrescrever nomes/mDNS dos peers.
  - **Fleet OTA Update**:
    - Ordenar lista selecionada colocando todos os peers com `!isThisDevice(dev)` antes do dispositivo local (`isThisDevice(dev)` por último).
    - Para cada dispositivo sequencialmente: enviar `www.bin` (se selecionado), aguardar resposta HTTP `200`, e então enviar `esp-miner.bin` (se selecionado), exibindo barra de progresso por arquivo e status (`Pending`, `Uploading WWW`, `Uploading Firmware`, `Done / Rebooting`, `Error`).
    - Se um peer falhar, registrar o erro na tabela do modal e continuar para os próximos peers antes de reiniciar o host local.
  - **Tabela Swarm**: ajustar larguras/classes PrimeFlex e quebra compacta de células secundárias (ex.: `DVFS / Clock` e ações) mantendo `overflow-x-auto` limpo.

## Risks / Trade-offs

- **[Risco] `POST /api/system/OTAWWW` e `POST /api/system/OTA` recebem preflight `OPTIONS` em chamadas cross-origin com `Content-Type: application/octet-stream`** → **Mitigação**: `http_server.c` já possui `api_options_uri` (`OPTIONS /api/*` -> `handle_options_request`), que responde com `set_cors_headers(req)`; adicionando `set_cors_headers(req)` também nos handlers `POST` de `/OTA` e `/OTAWWW`, tanto o preflight quanto o upload completo funcionam entre `.101`, `.102` e `.103`.
- **[Risco] Sync Settings enviar `stratumPassword` mascarada (`"*****"`)** → **Mitigação**: só incluir `stratumPassword` / `fallbackStratumPassword` no payload se o usuário informar explicitamente no modal (ou deixar sem sobrescrever senhas existentes dos peers caso não informado, mantendo comportamento igual ao `PoolComponent`).
- **[Risco] Host local reinicia antes de o browser ler a resposta final do último device no Fleet OTA** → **Mitigação**: como o host local fica por último, todos os peers remotos já concluíram; um timeout/reset de socket no último device ao reiniciar após `esp-miner.bin` `100%` é tratado com aviso informativo de reboot.

## Migration Plan

1. Aplicar correções em `main.c`, `global_state.h`, `nvs_config.c`, `http_server.c`, `system_api_json.c` e `openapi.yaml`, regenerando o cliente Angular (`npm run generate:api`) e atualizando `system.service.ts`.
2. Atualizar `HomeComponent`, `SystemComponent` e `SwarmComponent` + testes Jasmine (`npm run test:ci`).
3. Validar `./tools/run_qemu_tests.sh`, `npm run test:ci` e `idf.py build`.
4. **Rollback**: Alterações de HTTP/UI são compatíveis com NVS existente; caso um peer ainda esteja em firmware antigo sem CORS em `/OTA`, o Fleet OTA reporta erro claro orientando atualizar aquele peer localmente primeiro.
