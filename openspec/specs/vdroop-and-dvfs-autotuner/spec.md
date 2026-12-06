# vdroop-and-dvfs-autotuner Specification

## Purpose

Garante compensação automática de queda resistiva (*Vdroop*) em malha lenta (`10 s`, até `+20 mV`) e ajuste dinâmico de frequência e tensão em RAM segundo os 4 perfis DVFS (`Manual`, `Eficiência`, `Equilibrado` e `Performance`), respeitando os *Hard Caps* (`1000–1250 mV`, `400–675 MHz`, `32.0 W`).

## Requirements

### Requirement: Slow-Loop Vdroop Compensation
The system SHALL evaluate measured VCore (`core_voltage`) every `10 s` during normal stable mining (outside thermal soft-throttling and overheat mode, and after frequency transition stabilization) and adjust `vdroop_offset_mv` in `5 mV` steps up to a maximum cap of `+20 mV` while respecting the `1250 mV` VCore and `32.0 W` power limits.

#### Scenario: Resistive voltage drop increases Vdroop compensation
- **WHEN** `ASIC_initalized` is `true`, `!throttle_active`, `!overheat_mode`, `power <= 32.0 W`, at least `10 s` have elapsed since the last frequency change and last Vdroop evaluation, and `core_voltage < (base_voltage_mv - 5.0f)`
- **THEN** the system increases `vdroop_offset_mv` by `5 mV` up to a maximum of `20 mV` (clamped so `base_voltage_mv + vdroop_offset_mv <= 1250 mV`)

#### Scenario: Excess measured voltage or thermal throttling reduces or resets Vdroop offset
- **WHEN** `core_voltage > (base_voltage_mv + 5.0f)` during the `10 s` evaluation window or when `mining_stop()` / `overheat_mode` occurs
- **THEN** the system decreases `vdroop_offset_mv` by `5 mV` (down to `0 mV`) on overshoot, or resets `vdroop_offset_mv = 0` when mining stops

### Requirement: Manual and Efficiency DVFS Profiles
The system SHALL support `dvfs_profile = 0` (`Manual`) using NVS targets, and `dvfs_profile = 1` (`Efficiency`) operating within `500–600 MHz`, stepping RAM VCore in `5 mV` / `10 mV` increments every `60 s` to keep hash error `<= 0.5%` and locking a learned minimum VCore floor upon errors or watchdog events.

#### Scenario: Manual profile preserves user NVS target without auto-tuning offsets
- **WHEN** `dvfs_profile` is `0` (`Manual`)
- **THEN** the system zeroes DVFS auto-tuning offsets and learned bounds, using `target_frequency` and `target_voltage` from NVS (combined with thermal, watchdog, and Vdroop offsets)

#### Scenario: Efficiency profile lowers VCore when error rate is within 0.5%
- **WHEN** `dvfs_profile` is `1` (`Efficiency`), `!throttle_active`, `!overheat_mode`, and `60 s` have elapsed with `error_percentage <= 0.5%`
- **THEN** the system clamps base frequency within `500.0–600.0 MHz` and reduces DVFS RAM VCore by `5 mV` only while above `max(1000 mV, learned_min_vcore_mv)`; if `error_percentage > 0.5%` (with `power <= 32.0 W`), it increases VCore by `+10 mV` (up to `1250 mV`) and locks `learned_min_vcore_mv` at that stepped-up voltage

#### Scenario: Changing NVS target resets learned DVFS bounds
- **WHEN** the user modifies `target_frequency`, `target_voltage`, or `dvfs_profile` in NVS
- **THEN** the system clears `learned_min_vcore_mv` and `learned_max_freq_mhz` so the chip re-evaluates stability under the new configuration

### Requirement: Balanced and Performance DVFS Profiles
The system SHALL support `dvfs_profile = 2` (`Balanced`, `525–625 MHz`, fixed NVS VCore, error `<= 0.8%`) and `dvfs_profile = 3` (`Performance`, `550–675 MHz`, error `<= 1.0%`), locking per-chip learned limits, applying preventive thermal/power pullback before soft-throttling, and resetting learned limits on NVS changes.

#### Scenario: Balanced profile scales frequency while cool and low-error
- **WHEN** `dvfs_profile` is `2` (`Balanced`), `!throttle_active`, `!overheat_mode`, and `60 s` have elapsed
- **THEN** the system keeps `dvfs_voltage_offset_mv = 0`, scales RAM frequency up by `+12.5 MHz` up to `min(625.0 MHz, learned_max_freq_mhz)` while `chip_temp_avg < 64.0 °C`, `vr_temp < 80.0 °C`, `power <= 32.0 W`, and `error_percentage <= 0.8%`, or steps down by `-12.5 MHz` (down to `525.0 MHz`) and locks `learned_max_freq_mhz` when `error_percentage > 0.8%`

#### Scenario: Balanced profile performs preventive thermal pullback without locking ceiling
- **WHEN** `dvfs_profile` is `2` (`Balanced`), `chip_temp_avg >= 65.5 °C` or `vr_temp >= 84.0 °C` (below soft-throttling thresholds), `error_percentage <= 0.8%`, and current DVFS frequency exceeds `target_frequency`
- **THEN** the system steps DVFS frequency down by `-12.5 MHz` toward `target_frequency` without locking `learned_max_freq_mhz`, allowing recovery up to `learned_max_freq_mhz` once temperatures drop back below `64.0 °C` ASIC and `80.0 °C` VR

#### Scenario: Performance profile scales frequency and VCore up to envelope limits
- **WHEN** `dvfs_profile` is `3` (`Performance`), `!throttle_active`, `!overheat_mode`, and `60 s` have elapsed
- **THEN** the system steps frequency up by `+12.5 MHz` up to `min(675.0 MHz, learned_max_freq_mhz)` while cool and `power < 31.0 W`; on `error_percentage > 1.0%`, it steps VCore up by `+10 mV` and locks `learned_min_vcore_mv` if below `1250 mV` and `< 31.0 W`, or steps frequency down by `-12.5 MHz` and locks `learned_max_freq_mhz` otherwise; and if `chip_temp_avg >= 66.5 °C`, `vr_temp >= 87.0 °C`, or `power >= 31.2 W` while above `target_frequency`, it pulls back `-12.5 MHz` without locking `learned_max_freq_mhz`

### Requirement: Adaptive 2D Bandit DVFS Profile
The system SHALL support opt-in `dvfs_profile = 4` (`Adaptive`), optimizing low-variance effective hashrate (`expected_hashrate` safeguarded against stalls) minus ASIC error, continuous power efficiency, and thermal penalties over the `12.5 MHz` / `10 mV` grid (`400.0–675.0 MHz`, `1000–1250 mV`, `<= 32.0 W`), using unbiased physics UCB priors, dwell hysteresis, and drift decay that preserves visited-cell memory.

#### Scenario: Adaptive profile explores and converges within hard caps
- **WHEN** `dvfs_profile` is `4` (`Adaptive`), `ASIC_initalized` is `true`, `!throttle_active`, `!overheat_mode`, thermal/power headroom exists, and the evaluation interval (`>= 60 s`) elapses past minimum dwell hysteresis
- **THEN** the controller updates reward statistics from low-variance $H_{\text{eff}}$ minus error, continuous power efficiency, and temperature penalties, evaluates unvisited neighbors with an optimistic physics prior (no downward loop-order tie-breaking bias), and applies `±1` grid steps within hard caps

#### Scenario: Continuous power efficiency penalty prevents unnecessary VCore inflation at fixed frequency
- **WHEN** the chip operates below `28.0 W` at a fixed frequency with clean error rate (`error_percentage <= 0.3%`) and increasing `VCore` raises power draw without increasing effective hashrate
- **THEN** the continuous power penalty reduces reward monotonically with rising wattage and prevents unmotivated `+10 mV` steps

#### Scenario: Temporal discounting and drift detection trigger re-exploration
- **WHEN** minor transient exploration error ripples (`< 1.5%`) occur versus sustained thermal drift (`>= 2.5 °C`) or severe error jumps (`>= 1.5%`) across evaluation windows
- **THEN** previously visited grid cells retain their visited identity across gentle temporal discounting during normal operation, while real thermal/error drift accelerates forgetting so neighboring `(frequency, VCore)` points are re-evaluated

### Requirement: Adaptive DVFS Rollback, Pre-Watchdog Feedback, and RTC Persistence
Upon `pre_watchdog_trigger` or ASIC watchdog reset while in `Adaptive` (`4`), the system SHALL immediately step down to the last proven safe `(frequency, VCore)` point, heavily penalize the triggering grid cell, and preserve `adaptive_best_freq_mhz` and `adaptive_best_vcore_mv` across warm resets in `PcmRtcDiagnostics`.

#### Scenario: Pre-watchdog or watchdog event triggers immediate rollback and penalty
- **WHEN** `dvfs_profile` is `4` (`Adaptive`) and a `pre_watchdog_trigger` event or `ASIC_watchdog` reset occurs at the active grid cell
- **THEN** the controller records a severe negative reward and temporary exclusion for that cell, immediately restores RAM targets to the last proven safe point (or NVS safe baseline if none exists), and suppresses positive steps during the recovery cooldown

#### Scenario: Warm reset restores adaptive safe point unless NVS configuration changes
- **WHEN** the device performs a warm reset (`esp_reset_reason() != ESP_RST_POWERON`) with matching NVS fingerprint and valid `PcmRtcDiagnostics` magic and CRC32
- **THEN** the system restores `adaptive_best_freq_mhz` and `adaptive_best_vcore_mv` and initializes the adaptive controller near that safe point; if NVS `target_frequency`, `target_voltage`, or `dvfs_profile` changes, all bandit state and learned safe points are cleared

### Requirement: Overclock-Gated Adaptive 2D Bandit Ceiling up to 775 MHz
Under `Adaptive` (`dvfs_profile = 4`), the Bandit SHALL cap frequency at `675.0 MHz` when `overclockEnabled == 0` and unlock `500.0–775.0 MHz` exploration when `overclockEnabled == 1` (starting from safe `targetFrequency` or validated Warm-Start under all thermal, power, error, and CUSUM guards), with an explicit confirmation-gated UI toggle in Settings.

#### Scenario: Overclock disabled enforces conservative 675 MHz ceiling
- **WHEN** `dvfs_profile` is `4` (`Adaptive`) and `overclockEnabled` is `0` while the chip runs cool with low power and `0.00%` error at `675.0 MHz`
- **THEN** the Bandit does not explore or step above `675.0 MHz`

#### Scenario: Overclock enabled unlocks 687.5 to 775 MHz exploration starting from safe baseline
- **WHEN** `overclockEnabled` is `1` and `dvfs_profile` is `4` (`Adaptive`) starting at `targetFrequency = 625.0 MHz` with `power < 30.0 W`, `chip_temp < 64.5 °C`, `vr_temp < 82.0 °C`, and `error_percentage <= 0.5%`
- **THEN** the Bandit steps gradually in `+12.5 MHz` increments past `675.0 MHz` up to `775.0 MHz` (subject to power, thermal, error, and CUSUM rollback limits) and `EditComponent` labels the Adaptive option as `Adaptive (2D Bandit 500–775 MHz OC)`

#### Scenario: Disabling Overclock live clamps frequency back to 675 MHz or below
- **WHEN** the miner is operating above `675.0 MHz` under `Adaptive` and `overclockEnabled` changes from `1` to `0`
- **THEN** the Bandit immediately clamps its active index and safe point ceiling to `<= 675.0 MHz`

#### Scenario: AxeOS Settings provides explicit Overclock Mode toggle with confirmation
- **WHEN** the user opens AxeOS Settings (`EditComponent`) with `overclockEnabled == 0`
- **THEN** the UI provides an explicit button to enable Overclock Mode gated by a confirmation warning dialog (without requiring `?oc` in the URL), alongside the existing button to disable Overclock Mode when enabled

### Requirement: Rate-Limited NVS Warm-Start Persistence for Adaptive Safe Point
The system SHALL persist the Bandit's `adaptiveBestFreq`/`adaptiveBestVcore` and config fingerprint to NVS only after `>= 30 min` continuous stability and `>= 60 min` write cooldown, restore it on cold boot (`ESP_RST_POWERON`) when fingerprint matches, and clear it on target/OC changes or watchdog Level 2/3 rollbacks.

#### Scenario: Cold boot restores NVS Warm-Start when fingerprint matches
- **WHEN** the device previously stabilized at `700.0 MHz / 1160 mV` for `>= 30 min`, persisted the Warm-Start to NVS, and subsequently powers on (`ESP_RST_POWERON`) with unchanged `target_frequency`, `target_voltage`, `dvfs_profile`, and `overclockEnabled`
- **THEN** the Bandit initializes its starting operating point and `best_safe` state from the persisted NVS Warm-Start instead of restarting cold from `target_frequency`

#### Scenario: Flash wear protection rate-limits NVS Warm-Start updates
- **WHEN** the Bandit updates `adaptive_best_freq_mhz` or `adaptive_best_vcore_mv` multiple times within `< 60 min` or before `30 min` of continuous clean stability
- **THEN** only `RTC_NOINIT_ATTR` is updated immediately while NVS flash writes are deferred until both the stability dwell and `>= 60 min` cooldown have elapsed

#### Scenario: Target change or repeated watchdog rollbacks invalidate NVS Warm-Start
- **WHEN** the user modifies `target_frequency`, `target_voltage`, `dvfs_profile`, or disables `overclockEnabled`, or when Level 2/3 ASIC watchdog rollback occurs
- **THEN** the system clears the stored NVS Warm-Start so stale or unstable operating points are not re-applied across reboots
