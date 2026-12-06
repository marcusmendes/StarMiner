## ADDED Requirements

### Requirement: Two-Stage Pending-Share ACK Watchdog and Application-Layer RX Timeout
The system SHALL track pending Stratum V1 share ACKs and last RX activity in the application read loop, sending a `mining.ping` probe at `10 s` without RX and aborting to reconnect and penalize `pool_score` at `15 s` unacked stall or when RX inactivity exceeds the coin-aware receive timeout (`60 s` fast-block / `180 s` slow-block) while `esp_transport_read` returns `0`.

#### Scenario: Silent TCP stall triggers probe at 10 s and recovery upon RX response
- **WHEN** the miner submits a share on Stratum V1, receives no bytes for `10 s`, sends a `mining.ping` probe with an isolated probe request ID, and receives any valid JSON-RPC response (including a pool `Unknown method` error for that probe ID) before `15 s`
- **THEN** the system clears the pending-stall condition, continues mining without reconnecting, and MUST NOT count the probe reply as a rejected mining share or a fatal setup failure

#### Scenario: Sustained unacknowledged share stall at 15 s forces reconnect and penalizes pool score
- **WHEN** an unacknowledged share remains without any incoming Stratum V1 RX activity past `15 s` (including the `5 s` window after the `10 s` probe)
- **THEN** the Stratum V1 receive loop aborts immediately instead of waiting indefinitely on `0`-byte `select()` timeouts, records a disconnect event in `pool_score`, and hands off to reconnection or Smart Pool Failover

#### Scenario: Application-layer RX idle timeout enforces coin-aware ceiling without pending shares
- **WHEN** no shares are pending acknowledgment and `esp_transport_read` repeatedly returns `0` for longer than `60 s` on fast-block chains (`coin_block_time_s <= 60 s`) or `180 s` on slower chains (`coin_block_time_s > 60 s`)
- **THEN** the Stratum V1 receive loop treats the socket as stale/dead, closes the connection, records a disconnect penalty in `pool_score`, and reconnects
