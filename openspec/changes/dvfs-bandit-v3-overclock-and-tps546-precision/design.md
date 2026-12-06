# Design: Bandit 2D v3 com Overclock até 775 MHz, Warm-Start em NVS e Precisão do TPS546 (`dvfs-bandit-v3-overclock-and-tps546-precision`)

## Context

Veja [proposal.md](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/openspec/changes/dvfs-bandit-v3-overclock-and-tps546-precision/proposal.md).

Pontos verificados no código atual:
- [dvfs_bandit.h](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/components/asic/include/dvfs_bandit.h#L12-L22) fixa `DVFS_BANDIT_FREQ_STEPS = 15`, `DVFS_BANDIT_FREQ_MIN_MHZ = 500.0f` e `DVFS_BANDIT_FREQ_MAX_MHZ = 675.0f` (`12.5 MHz`/passo), alocado em PSRAM por `ensure_bandit_state_allocated()` em [power_management_task.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/tasks/power_management_task.c#L80-L92).
- [power_management_task.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/tasks/power_management_task.c#L1046-L1091) restaura `adaptive_best` apenas de `s_rtc_diag` (`RTC_NOINIT_ATTR`), zerando após `ESP_RST_POWERON`.
- [edit.component.ts](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/http_server/axe-os/src/app/components/edit/edit.component.ts#L64-L86) só ativa `overclockEnabled` via query param `?oc`, oferecendo botão em [edit.component.html](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/http_server/axe-os/src/app/components/edit/edit.component.html#L190-L191) apenas para **desabilitar**.
- [TPS546.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/power/TPS546.c#L340-L344) faz `(uint16_t)(value / powf(2.0f, (float)exponent))` (truncamento) e [TPS546.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/power/TPS546.c#L1216-L1239) executa `smb_write_word(VOUT_COMMAND)` + `smb_write_byte(OPERATION)` + `smb_read_byte(OPERATION)` a cada chamada.

## Goals / Non-Goals

**Goals:**
- Permitir que unidades com silício superior (ex.: `.103` a `21.9 W` / `59.9 °C`) explorem acima de `675 MHz` até `775 MHz` sob `Overclock Mode` explícito, mantendo `<= 675 MHz` por padrão e todas as barreiras térmicas/potência/CUSUM intactas.
- Evitar re-aprendizado completo após falta de energia sem causar desgaste prematuro na partição NVS.
- Corrigir a precisão de tensão no `TPS546` e reduzir em 2/3 o tráfego I2C durante degraus contínuos de VCore/Vdroop.

**Non-Goals:**
- Não alterar os limites dos perfis `Efficiency` (`500–600`), `Balanced` (`525–625`) ou `Performance` (`550–675`).
- Não elevar o *Hard Cap* de potência (`32.0 W` / `30.0 W` teto do Bandit) nem o *Hard Cap* de VCore (`1250 mV`).

## Decisions

### 1. Grade Dinâmica no Bandit 2D (`500..775 MHz`, `23 x 21` células) com Teto Condicionado a `overclockEnabled`
- **Escolha**:
  - Expandir `DVFS_BANDIT_FREQ_MAX_MHZ` para `775.0f` (`DVFS_BANDIT_FREQ_STEPS = 23`, `23 * 21 * ~24 B ≈ 11.6 KB` em PSRAM).
  - Adicionar `uint8_t max_freq_idx` (e `bool overclock_enabled`) ao `DvfsBanditState` (ou passar `max_freq_mhz` efetivo para `dvfs_bandit_set_ceiling()` / `dvfs_bandit_step()`):
    - `overclockEnabled == 0` → `max_freq_mhz = 675.0f` (`idx = 14`).
    - `overclockEnabled == 1` → `max_freq_mhz = 775.0f` (`idx = 22`).
  - Partida segura: ao iniciar em `dvfs_bandit_init()`, se não houver Warm-Start válido, `cur_freq_idx` parte de `min(target_frequency, 675.0f)` (respeitando `targetFrequency` do usuário como ponto de entrada seguro, e escalando `+12.5 MHz` a cada janela limpa).
  - Se `overclockEnabled` mudar de `1` para `0` em execução (`power_management_task.c`), `dvfs_bandit_set_max_freq(675.0f)` reduz imediatamente `cur_freq_idx` e `best_safe_freq_mhz` para `<= 675.0 MHz`.
- **Alternativas consideradas**:
  - Criar um campo separado `maxAdaptiveFreq` na API/NVS: descartado na exploração; `overclockEnabled` já existe em NVS/API/OpenAPI e traduz claramente a fronteira entre operação conservadora (`<= 675 MHz`) e exploração estendida (`<= 775 MHz`).

### 2. Warm-Start em NVS com *Fingerprint* e *Rate-Limit* Longo
- **Escolha**:
  - Armazenar em NVS (ex.: chave string compacta `dvfswarm` ou chaves dedicadas em `nvs_config.{h,c}` fora da API pública se não precisar expor em Settings, mantendo `adaptiveBestFreq`/`adaptiveBestVcore` já expostos em `system_api_json.c`): `freq_mhz`, `vcore_mv`, `fingerprint_crc32` (sobre `target_frequency`, `target_voltage`, `dvfs_profile`, `overclockEnabled`).
  - Regras de escrita em Flash (`power_management_task.c`):
    1. Somente quando `dvfs_profile == DVFS_PROFILE_ADAPTIVE` e houver `best_safe_freq_mhz > 0`.
    2. Exigir `>= 30 min` contínuos sem erro excessivo, throttling, pre-watchdog ou watchdog naquele ponto ótimo (ou desde o último boot/alteração).
    3. Respeitar intervalo mínimo de `>= 60 min` entre gravações NVS e só gravar se `(freq, vcore)` mudou em relação ao já salvo em NVS.
  - Regras de restauração no boot (`POWER_MANAGEMENT_task`):
    1. Se `s_rtc_diag` (`RTC_NOINIT_ATTR`) for válido (warm reset), ele tem precedência (mais recente).
    2. Caso contrário (`ESP_RST_POWERON`), ler o Warm-Start da NVS; se `fingerprint_crc32` bater e `freq <= effective_max_freq` e `vcore` estiver dentro `[1050, 1250]`, inicializar o Bandit nesse ponto.
  - Invalidação: limpar Warm-Start da NVS quando `freq_changed || volt_changed || profile_changed || oc_changed` ou em falha Level 2/3 do watchdog.
- **Alternativas consideradas**:
  - Gravar em NVS a cada mudança de `adaptive_best` (a cada ~2 min): riscaria milhares de ciclos de escrita na Flash ao longo de meses. O *rate-limit* `>= 30 min` estabilidade + `>= 60 min` cooldown limita a poucas escritas por semana.

### 3. Botão Explícito de Overclock Mode em `EditComponent`
- **Escolha**:
  - Em `edit.component.{ts,html}`, adicionar botão **Enable Overclock Mode** (visível quando `!settingsUnlocked`) que abre uma confirmação explícita (PrimeNG `ConfirmDialog` ou modal já existente no projeto) explicando o risco térmico/elétrico e o desbloqueio até `775 MHz` no modo Adaptive, chamando `saveOverclockSetting(1)`.
  - Atualizar `dvfsProfileOptions` dinamicamente conforme `settingsUnlocked`: `Adaptive (2D Bandit 500–675 MHz)` vs `Adaptive (2D Bandit 500–775 MHz OC)`.

### 4. Precisão `ULINEAR16` e Supressão de `PMBUS_OPERATION` Redundante no `TPS546`
- **Escolha**:
  - Em [TPS546.c](file:///Users/marcusmaciel/Projects/pessoal/StarMiner/main/power/TPS546.c#L340-L344): `return (uint16_t) lroundf(value / ldexpf(1.0f, exponent));` (equivalente exato a `powf(2.0f, exponent)` com arredondamento ao inteiro mais próximo).
  - Manter um estado `static bool s_vout_output_enabled = false;` (inicializado `false` em `TPS546_init()`, resetado em `TPS546_set_vout(0)`):
    - Quando `volts == 0`: escreve `PMBUS_OPERATION = OPERATION_OFF` e marca `s_vout_output_enabled = false`.
    - Quando `volts > 0`: escreve `PMBUS_VOUT_COMMAND`, loga `Vout changed to %.3f V`, e **só** escreve/relê `PMBUS_OPERATION = OPERATION_ON` se `!s_vout_output_enabled` (marcando `true` após confirmar `value8 == OPERATION_ON`).
- **Alternativas consideradas**:
  - Pular `PMBUS_OPERATION` sempre depois do init: perigoso após `mining_stop()` (`volts == 0`) que desliga o VRM. Rastrear `s_vout_output_enabled` garante religamento verificado após todo stop/overheat, economizando 2 transações I2C em 100% dos ajustes de VCore/Vdroop durante mineração ativa.

## Risks / Trade-offs

- **[Risco] Chip atinge teto térmico ou `STATUS_CML` ao explorar > `675 MHz` em placas com cooler padrão** → **Mitigação**: `overclockEnabled` permanece `0` por padrão, exigindo confirmação explícita; além disso o Bandit já recua por `power > 30.8 W`, `chip_temp >= 66.5 °C`, `vr_temp >= 86.0 °C`, `err > 1.0%` ou Pre-Watchdog CUSUM antes de chegar ao emergency (`75 °C` ASIC / `105 °C` VR).
- **[Risco] Estado `s_vout_output_enabled` dessincronizar se o TPS546 sofrer reset por Brownout/POR externo** → **Mitigação**: `TPS546_check_status()` já monitora `STATUS_WORD` (`OFF` / `MFR_POR`) a cada `100 ms`; se detectar `TPS546_STATUS_OFF` com mineração ativa ou `power_fault`, ou na dúvida resetar `s_vout_output_enabled = false` quando `STATUS_WORD & TPS546_STATUS_OFF` estiver setado, o próximo `TPS546_set_vout()` reativa `OPERATION_ON` automaticamente.

## Migration Plan

1. Expandir `dvfs_bandit.{h,c}` + `power_control_math.{h,c}` e rodar `test_dvfs_bandit.c` / `test_power_control.c` via `./tools/run_qemu_tests.sh`.
2. Adicionar Warm-Start NVS em `nvs_config.{h,c}` + `power_management_task.c` e melhorias do `TPS546.c`.
3. Atualizar `EditComponent` (`edit.component.{ts,html,spec.ts}`) e validar `npm run test:ci` + `idf.py build`.
4. **Rollback**: Desligar `Overclock Mode` em Settings retorna o Bandit imediatamente para `<= 675 MHz` e limpa o Warm-Start de OC.
