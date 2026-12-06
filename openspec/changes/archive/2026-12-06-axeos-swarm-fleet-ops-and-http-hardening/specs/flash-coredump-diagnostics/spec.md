## ADDED Requirements

### Requirement: Coredump Summary Telemetry and Erase Endpoint in API and AxeOS
The system SHALL cache any boot flash coredump ELF summary in `GlobalState`, expose `coredumpPresent` and `coredumpSummary` in `GET /api/system/info`, `openapi.yaml`, and `system.service.ts`, provide `POST /api/system/coredump/clear` to erase the `coredump` partition, and render status plus **Clear Coredump** in `SystemComponent`.

#### Scenario: Device with stored flash coredump exposes summary and allows clearing from System tab
- **WHEN** a device boots with a valid coredump in flash (`coredumpPresent = true`) and the user opens AxeOS `SystemComponent` and clicks **Clear Coredump**
- **THEN** `GET /api/system/info` reports `coredumpPresent: true` and `coredumpSummary`, `POST /api/system/coredump/clear` erases the flash partition and updates `coredumpPresent` to `false`, and `SystemComponent` updates its diagnostic row accordingly

#### Scenario: Device without stored coredump reports clean state
- **WHEN** no valid coredump image exists in flash
- **THEN** `GET /api/system/info` reports `coredumpPresent: false` and `coredumpSummary: ""` without failing `esp_core_dump_image_check()`
