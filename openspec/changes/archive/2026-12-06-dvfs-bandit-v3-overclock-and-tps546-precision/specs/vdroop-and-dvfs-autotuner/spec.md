## ADDED Requirements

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
