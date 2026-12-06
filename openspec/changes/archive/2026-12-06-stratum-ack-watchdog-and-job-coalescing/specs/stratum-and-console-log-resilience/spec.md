## ADDED Requirements

### Requirement: Pool-Threshold Filtering of ASIC Nonce Info Logs
`ASIC_result_task` SHALL emit individual ASIC nonce completion logs at `ESP_LOGI` only when `nonce_diff >= job_snapshot.pool_diff`, and SHALL log sub-`pool_diff` hardware nonces at `ESP_LOGD` so diagnostic events remain retained in the `512 KB` circular `log_buffer`.

#### Scenario: Sub-pool-difficulty nonce logged at DEBUG while qualified share stays at INFO
- **WHEN** `ASIC_result_task` processes an ASIC nonce with `nonce_diff < job_snapshot.pool_diff` under default `INFO` log level
- **THEN** the nonce updates internal hashrate/scoreboard accounting normally without emitting an `ESP_LOGI` line to `log_buffer`, whereas a nonce with `nonce_diff >= job_snapshot.pool_diff` still emits `ESP_LOGI`
