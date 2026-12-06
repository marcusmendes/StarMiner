## ADDED Requirements

### Requirement: HTTP Server Memory Safety, Handler Capacity, OTA CORS, and Conditional Captive DNS
The HTTP server (`main/http_server/http_server.c`) SHALL free every allocated `cJSON` response object across all branches of `PATCH /api/system`, SHALL configure `max_uri_handlers >= 32`, SHALL apply `set_cors_headers(req)` and perform safe state cleanup (`esp_ota_abort` when active and `is_firmware_update = false`) on `POST /api/system/OTA` and `POST /api/system/OTAWWW` error paths, and SHALL start the captive portal DNS server only when the device is operating in SoftAP mode.

#### Scenario: Normal settings PATCH releases response JSON without heap leak
- **WHEN** a client submits `PATCH /api/system` without changing `hostname`
- **THEN** the server returns `200 OK` and frees all temporary `cJSON` objects so `freeHeap` / `freeHeapSpiram` does not leak across repeated saves

#### Scenario: Cross-origin OTA and WWW upload succeeds for LAN Swarm peers
- **WHEN** an AxeOS Swarm browser tab on `.101` sends `POST /api/system/OTAWWW` or `POST /api/system/OTA` to peer `.102` on the private LAN
- **THEN** the peer responds with valid `Access-Control-Allow-Origin` CORS headers, and any aborted/incomplete upload resets `is_firmware_update = false` (and calls `esp_ota_abort` for firmware OTA)

#### Scenario: Captive DNS server stays inactive during normal STA operation
- **WHEN** the miner boots into normal Wi-Fi STA mode with `apEnabled == 0`
- **THEN** the captive portal DNS server (`dns_server`) is not started unnecessarily

### Requirement: Account-Mode Pool Card Formatting and PSRAM Default Chart Telemetry
When `coinUserIsAddress === 0` or `coinTicker === 'SHA256'`, `HomeComponent` SHALL render the pool username without `AddressPipe` spacing/truncation and SHALL hide the `Fee / Share` payout row; additionally, firmware defaults SHALL initialize `statsFrequency` to `10` seconds when PSRAM is available (`nvs_config.c` / `statistics_task.c`) and `HomeComponent` SHALL display an empty-state hint when `statsFrequency === 0`.

#### Scenario: Account-based pool renders clean worker string and omits false Share 0% row
- **WHEN** `SystemInfo` reports `coinUserIsAddress = 0` and `stratumUser = "mendesxx.Bitaxe"`
- **THEN** `HomeComponent` displays `mendesxx.Bitaxe` verbatim (not `mend esxx.Bitaxe`) and hides the `Share: 0%` payout row

#### Scenario: Fresh PSRAM-enabled device records chart statistics by default
- **WHEN** NVS `statsFrequency` is unset on a device with initialized PSRAM
- **THEN** the device defaults to `10` seconds logging cadence so the Home chart populates historical points immediately upon opening the dashboard
