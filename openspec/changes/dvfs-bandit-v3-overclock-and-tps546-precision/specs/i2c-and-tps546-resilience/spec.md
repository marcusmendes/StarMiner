## ADDED Requirements

### Requirement: Rounded ULINEAR16 Conversion and Redundant-Operation Suppression in TPS546
The TPS546 driver (`main/power/TPS546.c`) SHALL use nearest-integer rounding (`lroundf`) when converting desired core voltages to `ULINEAR16` in `float_2_ulinear16()`, SHALL log commanded voltages with millivolt resolution (`%.3f V`), and SHALL suppress redundant `PMBUS_OPERATION = OPERATION_ON` writes and readbacks during live voltage stepping when the regulator output is already confirmed ON.

#### Scenario: ULINEAR16 rounding avoids systematic downward truncation
- **WHEN** `TPS546_set_vout(1.150f)` is called with `VOUT_MODE` exponent `-9` (`2^-9` step, `1.150 * 512 = 588.8`)
- **THEN** `float_2_ulinear16()` computes `589` (`~1.1504 V`) via `lroundf` instead of truncating to `588` (`~1.1484 V`), and logs `1.150 V` (`%.3f V`)

#### Scenario: Live VCore step skips redundant PMBUS_OPERATION write and readback
- **WHEN** the TPS546 output is already tracked as `OPERATION_ON` and `TPS546_set_vout()` adjusts `VOUT_COMMAND` by `+5 mV` or `-10 mV` for Vdroop/DVFS
- **THEN** the driver writes `PMBUS_VOUT_COMMAND` without re-issuing `PMBUS_OPERATION` write/readback I2C transactions, whereas `OFF -> ON` and `ON -> OFF` (`volts == 0`) transitions still execute and verify `PMBUS_OPERATION`
