## ADDED Requirements

### Requirement: Burst Coalescing of Queued Mining Notifications
When multiple mining notifications are already queued in `stratum_queue` at dequeue time (such as after a TCP stall recovery burst), `create_jobs_task` SHALL coalesce intermediate queued items to the newest notification, freeing every discarded item using `free_fn`, and SHALL preserve `clean_jobs = true` if any coalesced item in the burst carried `clean_jobs = true`.

#### Scenario: Burst of queued V1 notifications coalesces to latest job while preserving clean_jobs
- **WHEN** `stratum_queue` holds multiple queued `mining_notify` items (e.g., `[job_a(clean=true), job_b(clean=false), job_c(clean=false)]`) when `create_jobs_task` dequeues work
- **THEN** `create_jobs_task` frees `job_a` and `job_b` cleanly via `free_fn`, generates ASIC work exclusively for `job_c`, and preserves `clean_jobs = true` so expired jobs are not hashed unnecessarily

#### Scenario: Protocol switch during queued burst safely frees old-protocol items
- **WHEN** `stratum_protocol` changes concurrently while queued items are being drained or coalesced
- **THEN** `create_jobs_task` discards stale-protocol work safely without invoking a mismatched protocol destructor
