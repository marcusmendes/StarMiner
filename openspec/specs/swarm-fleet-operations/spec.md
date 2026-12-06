# swarm-fleet-operations Specification

## Purpose

Provê operações coordenadas de gerenciamento de frota no AxeOS Swarm, incluindo sincronização seletiva de configurações entre dispositivos e atualização Fleet OTA sequencial segura com preservação de identidade por minerador.

## Requirements

### Requirement: Selective Fleet Settings Synchronization with Worker Suffix Preservation
`SwarmComponent` SHALL provide a **Sync Settings to Fleet** workflow allowing the user to select target fleet peers and choose which configuration groups to copy from the current device (**Pool & Smart Failover**, **DVFS, Clock & Overclock**, **Fan & Target Temp**), SHALL preserve each target peer's `hostname`, and SHALL support preserving each peer's existing worker suffix or auto-generating `.<peer-hostname>` suffixes from the source base account/address.

#### Scenario: Syncing Pool and DVFS settings preserves peer hostnames and assigns unique worker suffixes
- **WHEN** the user opens **Sync Settings to Fleet** on `bitaxe-fdd0`, selects peers `.102` and `.103`, checks Pool + DVFS groups, and chooses automatic `.<hostname>` worker suffix mode
- **THEN** each peer receives `PATCH /api/system` with the synced Pool/DVFS fields, its original `hostname` remains untouched, and `stratumUser` / `fallbackStratumUser` become `<base>.<peer-hostname>` (or preserve the peer's existing suffix when preserve-suffix mode is chosen)

### Requirement: Safe Sequential Fleet OTA Update (Peers First, Local Host Last)
`SwarmComponent` SHALL provide a **Fleet OTA Update** workflow that uploads selected `www.bin` and/or `esp-miner.bin` files sequentially across selected devices, flashing `www.bin` before `esp-miner.bin` on every device, ordering remote LAN peers before the current browser host device, and reporting per-device progress and completion/error status without aborting remaining peers on a single failure.

#### Scenario: Updating 3-device fleet uploads to remote peers before restarting local host
- **WHEN** the user initiates a Fleet OTA with `www.bin` and `esp-miner.bin` from `http://192.168.1.101/#/swarm` targeting `.101`, `.102`, and `.103`
- **THEN** `SwarmComponent` uploads `www.bin` then `esp-miner.bin` to `.102` and `.103` first, waits for completion/error per device, and executes `POST /api/system/OTAWWW` and `POST /api/system/OTA` on the local host `.101` last so the browser session stays alive throughout peer updates

### Requirement: Responsive Swarm Fleet Table Presentation
The Swarm fleet table (`SwarmComponent`) SHALL remain readable and expose device `Version` and action buttons without clipping interactive controls offscreen on standard desktop/laptop viewports (`~980 px`–`1280 px`).

#### Scenario: Table remains usable on 987 px viewport
- **WHEN** the user views `SwarmComponent` in table/list view at `987 px` viewport width
- **THEN** all action buttons (`Edit`, `Pause/Resume`, `Restart`, `Identify`, `Remove`) and key telemetry columns remain accessible via responsive column sizing and clean horizontal scroll containment
