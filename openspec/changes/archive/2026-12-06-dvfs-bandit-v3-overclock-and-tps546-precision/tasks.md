# Tasks: Bandit 2D v3 com Overclock até 775 MHz, Warm-Start em NVS e Precisão do TPS546 (`dvfs-bandit-v3-overclock-and-tps546-precision`)

## 1. Grade Estendida do Bandit 2D e Limites Condicionais (`components/asic`)

- [x] 1.1 Atualizar `components/asic/include/dvfs_bandit.h`, `components/asic/dvfs_bandit.c`, `components/asic/include/power_control_math.h` e `components/asic/power_control_math.c` para expandir a grade até `775.0 MHz` (`23 x 21`), aplicando teto dinâmico (`675.0 MHz` quando `overclockEnabled == 0` e `775.0 MHz` quando `overclockEnabled == 1`), partida segura a partir de `targetFrequency` e *clamping* imediato para `<= 675.0 MHz` ao desativar Overclock.
- [x] 1.2 Ampliar `components/asic/test/test_dvfs_bandit.c` e `components/asic/test/test_power_control.c` validando bloqueio em `675.0 MHz` com OC desligado, exploração `687.5..775.0 MHz` com OC ligado sob barreiras térmicas/potência/erro, *clamping* imediato ao desligar OC e cálculo de *fingerprint* de Warm-Start, executando `./tools/run_qemu_tests.sh`.

## 2. Warm-Start NVS e Precisão / Otimização I2C do TPS546 (`main/`)

- [x] 2.1 Adicionar persistência de Warm-Start em `main/nvs_config.{h,c}` e integrá-la em `main/tasks/power_management_task.c` com *fingerprint* (`target_frequency`, `target_voltage`, `dvfs_profile`, `overclockEnabled`), gravação condicionada a `>= 30 min` de estabilidade contínua e *rate-limit* `>= 60 min`, restauração em `ESP_RST_POWERON` (preservando precedência do `RTC_NOINIT_ATTR` em warm resets) e invalidação em mudanças de alvo/OC ou watchdog Level 2/3, verificando compilação via `idf.py build`.
- [x] 2.2 Atualizar `main/power/TPS546.c` usando `lroundf()` em `float_2_ulinear16()`, log `%.3f V` em `TPS546_set_vout()` e supressão de escrita/releitura redundante de `PMBUS_OPERATION = OPERATION_ON` durante ajustes vivos (resetando o flag em `TPS546_init()`, `volts == 0` e `TPS546_STATUS_OFF`), validando arredondamento/comportamento em teste unitário e `idf.py build`.

## 3. UI Explícita de Overclock Mode e Rótulo Dinâmico (`axe-os`)

- [x] 3.1 Atualizar `main/http_server/axe-os/src/app/components/edit/edit.component.{ts,html}` com botão explícito **Enable Overclock Mode** protegido por confirmação de segurança (sem exigir `?oc` na URL) e rótulo dinâmico `Adaptive (2D Bandit 500–675 MHz)` / `Adaptive (2D Bandit 500–775 MHz OC)`.
- [x] 3.2 Ampliar `edit.component.spec.ts` verificando o fluxo de confirmação ao habilitar/desabilitar Overclock Mode e atualização dinâmica do rótulo do perfil Adaptive, validando 100% de aprovação via `npm run test:ci` em `main/http_server/axe-os`.

## 4. Verificação Integrada

- [x] 4.1 Executar `./tools/run_qemu_tests.sh`, `npm run test:ci` em `main/http_server/axe-os` e `idf.py build` confirmando zero regressões e tamanho de imagem compatível com as partições OTA existentes.

## Workflow follow-up

- Após validar em hardware (especialmente na `bitaxe-41ac` / `.103` com `Overclock Mode` habilitado e observando teto térmico/potência e redução de `STATUS_CML`), arquivar via `/openspec-archive-change dvfs-bandit-v3-overclock-and-tps546-precision`.
