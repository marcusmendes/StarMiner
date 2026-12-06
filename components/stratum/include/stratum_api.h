#ifndef STRATUM_API_H
#define STRATUM_API_H

#include <stdint.h>
#include <stdbool.h>
#include <sys/time.h>
#include <esp_transport.h>

#define MAX_MERKLE_BRANCHES 32
#define HASH_SIZE 32
#define COINBASE_SIZE 100
#define COINBASE2_SIZE 128
#define MAX_REQUEST_IDS 1024
#define MAX_EXTRANONCE_2_LEN 32
#define MAX_POOL_MESSAGE_LEN 256

typedef enum
{
    METHOD_UNKNOWN,
    MINING_NOTIFY,
    MINING_SET_DIFFICULTY,
    MINING_SET_VERSION_MASK,
    MINING_SET_EXTRANONCE,
    MINING_PING,
    STRATUM_RESULT,
    STRATUM_RESULT_SUBSCRIBE,
    STRATUM_RESULT_CONFIGURE,
    CLIENT_RECONNECT,
    CLIENT_SHOW_MESSAGE,
    CLIENT_GET_VERSION,
} stratum_method;

typedef enum
{
    DISABLED = 0,
    BUNDLED_CRT = 1,
    CUSTOM_CRT = 2,
} tls_mode;

typedef struct
{
    char *job_id;
    char *prev_block_hash;
    char *coinbase_1;
    char *coinbase_2;
    uint8_t *merkle_branches;
    size_t n_merkle_branches;
    uint32_t version;
    uint32_t target;
    uint32_t ntime;
    bool clean_jobs;
    uint32_t job_epoch;
} mining_notify;

typedef struct
{
    char *extranonce_str;
    int extranonce_2_len;

    int message_id;
    // Indicates the type of request the message represents.
    stratum_method method;

    // mining.notify
    mining_notify *mining_notification;
    // mining.set_difficulty
    double new_difficulty;
    // mining.set_version_mask
    uint32_t version_mask;
    // result
    bool response_success;
    char *error_str;
    char *show_message;
    char *version_string;
} StratumApiV1Message;

typedef struct {
    int64_t timestamp_us;
    bool tracking;
} RequestTiming;

#define STRATUM_ACK_PROBE_TIMEOUT_US       (10LL * 1000000LL)
#define STRATUM_ACK_RECONNECT_TIMEOUT_US   (15LL * 1000000LL)
#define STRATUM_ACK_PROBE_GRACE_US         (5LL * 1000000LL)
#define STRATUM_RX_IDLE_FAST_TIMEOUT_US    (60LL * 1000000LL)
#define STRATUM_RX_IDLE_SLOW_TIMEOUT_US    (180LL * 1000000LL)
#define STRATUM_WATCHDOG_MAX_PENDING       64

typedef enum {
    STRATUM_WATCHDOG_ACTION_NONE = 0,
    STRATUM_WATCHDOG_ACTION_PROBE = 1,
    STRATUM_WATCHDOG_ACTION_RECONNECT = 2,
} stratum_watchdog_action_t;

typedef struct {
    int request_id;
    int64_t sent_us;
    bool active;
} StratumWatchdogPendingShare;

typedef struct {
    int64_t oldest_unacked_us;
    int64_t last_rx_us;
    int64_t probe_sent_us;
    int64_t rx_idle_timeout_us;
    bool probe_sent;
    int probe_request_id;
    uint16_t pending_share_count;
    StratumWatchdogPendingShare pending_shares[STRATUM_WATCHDOG_MAX_PENDING];
} StratumAckWatchdogState;

typedef int (*stratum_get_uid_fn)(void *ctx);

void stratum_ack_watchdog_init(StratumAckWatchdogState *state, int64_t now_us, uint32_t coin_block_time_s);
void stratum_ack_watchdog_set_coin_block_time(StratumAckWatchdogState *state, uint32_t coin_block_time_s);
void stratum_ack_watchdog_record_share_tx(StratumAckWatchdogState *state, int request_id, int64_t now_us);
void stratum_ack_watchdog_record_share_ack(StratumAckWatchdogState *state, int request_id);
void stratum_ack_watchdog_record_rx(StratumAckWatchdogState *state, int64_t now_us);
void stratum_ack_watchdog_mark_probe_sent(StratumAckWatchdogState *state, int probe_request_id, int64_t now_us);
bool stratum_ack_watchdog_handle_probe_response(StratumAckWatchdogState *state, int message_id);
stratum_watchdog_action_t stratum_ack_watchdog_evaluate(const StratumAckWatchdogState *state, int64_t now_us);
int stratum_ack_watchdog_next_poll_ms(const StratumAckWatchdogState *state, int64_t now_us, int max_poll_ms);

esp_transport_handle_t STRATUM_V1_transport_init(tls_mode tls, char * cert);

void STRATUM_V1_initialize_buffer();

char *STRATUM_V1_receive_jsonrpc_line(esp_transport_handle_t transport);

char *STRATUM_V1_receive_jsonrpc_line_ex(esp_transport_handle_t transport,
                                         StratumAckWatchdogState *watchdog,
                                         stratum_get_uid_fn get_uid_fn,
                                         void *uid_ctx);

void STRATUM_V1_set_watchdog(StratumAckWatchdogState *watchdog);

void STRATUM_V1_watchdog_set_coin_block_time(StratumAckWatchdogState *watchdog, uint32_t coin_block_time_s);

bool STRATUM_V1_watchdog_handle_probe_response(StratumAckWatchdogState *watchdog, int message_id);

void STRATUM_V1_clear_request_timings(void);

int STRATUM_V1_send_ping(esp_transport_handle_t transport, int send_uid);

int STRATUM_V1_subscribe(esp_transport_handle_t transport, int send_uid, const char * model);

bool STRATUM_V1_parse(StratumApiV1Message *message, const char *stratum_json);

void STRATUM_V1_reset_message(StratumApiV1Message *message);

void STRATUM_V1_free_mining_notify(mining_notify *params);

int STRATUM_V1_authorize(esp_transport_handle_t transport, int send_uid, const char *username, const char *pass);

int STRATUM_V1_configure_version_rolling(esp_transport_handle_t transport, int send_uid, uint32_t * version_mask);

int STRATUM_V1_pong(esp_transport_handle_t transport, int message_id);

int STRATUM_V1_send_version(esp_transport_handle_t transport, int message_id);

int STRATUM_V1_suggest_difficulty(esp_transport_handle_t transport, int send_uid, uint32_t difficulty);

int STRATUM_V1_extranonce_subscribe(esp_transport_handle_t transport, int send_uid);

int STRATUM_V1_submit_share(esp_transport_handle_t transport, int send_uid, const char *username, const char *job_id,
                            const char *extranonce_2, const uint32_t ntime, const uint32_t nonce,
                            const uint32_t version_bits, uint64_t *out_sent_time_us);

float STRATUM_V1_get_response_time_ms(int request_id, int64_t receive_time_us);

#endif // STRATUM_API_H