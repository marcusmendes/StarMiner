# Proposal: Bandit 2D v3 com Overclock até 775 MHz, Warm-Start em NVS e Precisão do TPS546 (`dvfs-bandit-v3-overclock-and-tps546-precision`)

## Why

A telemetria em campo da Bitaxe `bitaxe-41ac` (`192.168.1.103`, GammaV2 BM1370) mostra o Bandit 2D no perfil `Adaptive` encostado no teto fixo de `675.0 MHz` (`dvfs_bandit.h:17` / `power_control_math.h:29`) operando a apenas `21.9 W`, `59.9 °C` no ASIC, `68.0 °C` no VR, fan a `31%` e `0.00%` de erro — deixando margem significativa de silício ociosa. Além disso, o ponto seguro aprendido pelo Bandit (`adaptive_best`) só sobrevive a reboots de software via `RTC_NOINIT_ATTR` (perdendo o aprendizado em quedas de energia), a ativação do `Overclock Mode` depende hoje do parâmetro oculto `?oc` na URL, e o driver `TPS546.c` trunca conversões `ULINEAR16` (causando erro sistemático de ~`1.6 mV` para baixo), registra tensão com apenas 2 casas decimais e executa escritas/releituras redundantes de `PMBUS_OPERATION` em cada ajuste de `5 mV` de VCore mesmo com eventos recorrentes de `STATUS_CML=0x02` no barramento I2C.

## What Changes

- **Grade do Bandit 2D expandida até `775 MHz` condicionada ao `Overclock Mode`**: expandir a grade em PSRAM para cobrir `500.0..775.0 MHz` (`23 x 21` células, ~`11.6 KB`). Quando `overclockEnabled == 0`, o teto ativo permanece estritamente em `675.0 MHz`; quando `overclockEnabled == 1`, a exploração acima de `675.0 MHz` até `775.0 MHz` é liberada, partindo sempre da `targetFrequency` segura (ou de um *Warm-Start* validado) e mantendo todas as barreiras de proteção (`power < 30.0 W`, `chip_temp < 64.5 °C`, `vr_temp < 82.0 °C`, `error <= 0.5%`, soft-throttle, pré-watchdog CUSUM e watchdog rígido). Se `overclockEnabled` voltar para `0` em tempo real, o teto volta imediatamente para `<= 675.0 MHz`.
- **Botão explícito de `Overclock Mode` em Settings (`EditComponent`)**: adicionar controle explícito com modal/diálogo de confirmação em `EditComponent` para habilitar ou desabilitar `overclockEnabled` sem depender de `?oc` na URL, e atualizar dinamicamente o rótulo da opção `Adaptive` (`500–675 MHz` vs `500–775 MHz OC`).
- **Warm-Start persistido em NVS com *rate-limit* longo**: armazenar `(adaptive_best_freq, adaptive_best_vcore)` junto a um *fingerprint* de configuração (`target_frequency`, `target_voltage`, `dvfs_profile`, `overclockEnabled`) em NVS somente após estabilidade contínua consolidada (`>= 30 min`) e com intervalo mínimo entre gravações (`>= 60 min`) para zerar desgaste de Flash, restaurando após `ESP_RST_POWERON` e invalidando automaticamente quando o usuário alterar alvos/OC ou ocorrer rollback severo.
- **Precisão `ULINEAR16` e redução de tráfego I2C no `TPS546`**: substituir truncamento por arredondamento `lroundf()` em `float_2_ulinear16()`, logar `%.3f V` em `TPS546_set_vout()`, e suprimir o reenvio/releitura redundante de `PMBUS_OPERATION = OPERATION_ON` durante passos vivos de VCore/Vdroop quando o regulador já estiver confirmado ligado (`ON`), preservando escrita+verificação completa nas transições `OFF -> ON` e `ON -> OFF`.
- **Testes automatizados**: ampliar `test_dvfs_bandit.c`, `test_power_control.c` (QEMU Unity) e `edit.component.spec.ts` (Jasmine) cobrindo teto condicional de `675` vs `775 MHz`, *clamping* ao desabilitar OC, validação de *fingerprint*/rate-limit de Warm-Start, arredondamento `ULINEAR16` e UI de `EditComponent`.

## Capabilities

### New Capabilities
<!-- Sem nova capability; estende as specs de DVFS/Vdroop e I2C/TPS546 -->

### Modified Capabilities
- `vdroop-and-dvfs-autotuner`: Suportar teto do Bandit 2D condicionado a `overclockEnabled` (`675.0 MHz` padrão / `775.0 MHz` OC), controle explícito de Overclock Mode em Settings e persistência *Warm-Start* em NVS com *rate-limit* e *fingerprint*.
- `i2c-and-tps546-resilience`: Adotar arredondamento `lroundf` na conversão `ULINEAR16`, log em milivolts (`%.3f V`) e supressão de escritas/leituras redundantes de `PMBUS_OPERATION` durante ajustes vivos de tensão.

## Impact

- **Algoritmo DVFS & Testes (`components/asic/`)**: `include/dvfs_bandit.h`, `dvfs_bandit.c`, `include/power_control_math.h`, `power_control_math.c`, `test/test_dvfs_bandit.c`, `test/test_power_control.c`.
- **NVS, Power & Regulador (`main/`)**: `nvs_config.{h,c}`, `tasks/power_management_task.c`, `power/TPS546.c`.
- **Axe-OS (`main/http_server/axe-os/`)**: `src/app/components/edit/edit.component.{ts,html,spec.ts}`.
