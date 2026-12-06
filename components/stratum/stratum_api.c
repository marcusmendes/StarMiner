/******************************************************************************
 *  *
 * References:
 *  1. Stratum Protocol - [link](https://reference.cash/mining/stratum-protocol)
 *****************************************************************************/

#include "stratum_api.h"
#include "cJSON.h"
#include "esp_log.h"
#include "esp_app_desc.h"
#include "esp_transport.h"
#include "esp_transport_ssl.h"
#include "esp_transport_tcp.h"
#include "esp_crt_bundle.h"
#include "utils.h"
#include "esp_timer.h"
#include "esp_heap_caps.h"
#include "sdkconfig.h"
#ifdef CONFIG_SPIRAM
#include "esp_psram.h"
#endif
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <stdbool.h>
#include <pthread.h>

static inline bool stratum_psram_available(void)
{
#ifdef CONFIG_SPIRAM
    return esp_psram_is_initialized();
#else
    return false;
#endif
}

#define TRANSPORT_TIMEOUT_MS 5000
#define BUFFER_SIZE 1024
#define MAX_EXTRANONCE_2_LEN 32
static const char * TAG = "stratum_api";

static char * json_rpc_buffer = NULL;
static size_t json_rpc_buffer_size = 0;

static RequestTiming *request_timings = NULL;
static StratumAckWatchdogState *s_active_watchdog = NULL;
static pthread_mutex_t s_timing_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t s_tx_mutex = PTHREAD_MUTEX_INITIALIZER;

static void recompute_oldest_unacked(StratumAckWatchdogState *state)
{
    int64_t oldest = 0;
    bool has_any = false;
    for (int i = 0; i < STRATUM_WATCHDOG_MAX_PENDING; i++) {
        if (state->pending_shares[i].active) {
            if (!has_any || state->pending_shares[i].sent_us < oldest) {
                oldest = state->pending_shares[i].sent_us;
                has_any = true;
            }
        }
    }
    state->oldest_unacked_us = has_any ? oldest : 0;
}

void stratum_ack_watchdog_set_coin_block_time(StratumAckWatchdogState *state, uint32_t coin_block_time_s)
{
    if (!state) {
        return;
    }
    bool fast_coin = (coin_block_time_s > 0 && coin_block_time_s <= 60);
    state->rx_idle_timeout_us = fast_coin ? STRATUM_RX_IDLE_FAST_TIMEOUT_US : STRATUM_RX_IDLE_SLOW_TIMEOUT_US;
}

void stratum_ack_watchdog_init(StratumAckWatchdogState *state, int64_t now_us, uint32_t coin_block_time_s)
{
    if (!state) {
        return;
    }
    memset(state, 0, sizeof(*state));
    state->last_rx_us = now_us;
    state->probe_request_id = -1;
    stratum_ack_watchdog_set_coin_block_time(state, coin_block_time_s);
}

void stratum_ack_watchdog_record_share_tx(StratumAckWatchdogState *state, int request_id, int64_t now_us)
{
    if (!state || request_id < 0) {
        return;
    }

    int free_idx = -1;
    for (int i = 0; i < STRATUM_WATCHDOG_MAX_PENDING; i++) {
        if (state->pending_shares[i].active) {
            if (state->pending_shares[i].request_id == request_id) {
                state->pending_shares[i].sent_us = now_us;
                recompute_oldest_unacked(state);
                return;
            }
        } else if (free_idx < 0) {
            free_idx = i;
        }
    }

    if (free_idx >= 0) {
        state->pending_shares[free_idx].request_id = request_id;
        state->pending_shares[free_idx].sent_us = now_us;
        state->pending_shares[free_idx].active = true;
        state->pending_share_count++;
        recompute_oldest_unacked(state);
    }
}

void stratum_ack_watchdog_record_share_ack(StratumAckWatchdogState *state, int request_id)
{
    if (!state || request_id < 0) {
        return;
    }

    for (int i = 0; i < STRATUM_WATCHDOG_MAX_PENDING; i++) {
        if (state->pending_shares[i].active && state->pending_shares[i].request_id == request_id) {
            state->pending_shares[i].active = false;
            if (state->pending_share_count > 0) {
                state->pending_share_count--;
            }
            recompute_oldest_unacked(state);
            return;
        }
    }
}

void stratum_ack_watchdog_record_rx(StratumAckWatchdogState *state, int64_t now_us)
{
    if (!state) {
        return;
    }
    state->last_rx_us = now_us;
    state->probe_sent = false;
    state->probe_sent_us = 0;
}

void stratum_ack_watchdog_mark_probe_sent(StratumAckWatchdogState *state, int probe_request_id, int64_t now_us)
{
    if (!state) {
        return;
    }
    state->probe_sent = true;
    state->probe_sent_us = now_us;
    state->probe_request_id = probe_request_id;
}

bool stratum_ack_watchdog_handle_probe_response(StratumAckWatchdogState *state, int message_id)
{
    if (!state || state->probe_request_id < 0 || message_id < 0) {
        return false;
    }
    if (message_id != state->probe_request_id) {
        return false;
    }
    state->probe_sent = false;
    state->probe_sent_us = 0;
    state->probe_request_id = -1;
    return true;
}

stratum_watchdog_action_t stratum_ack_watchdog_evaluate(const StratumAckWatchdogState *state, int64_t now_us)
{
    if (!state) {
        return STRATUM_WATCHDOG_ACTION_NONE;
    }

    int64_t rx_idle_us = (now_us > state->last_rx_us) ? (now_us - state->last_rx_us) : 0;
    int64_t rx_ceiling_us = (state->rx_idle_timeout_us > 0)
        ? state->rx_idle_timeout_us
        : STRATUM_RX_IDLE_SLOW_TIMEOUT_US;

    if (rx_idle_us >= rx_ceiling_us) {
        return STRATUM_WATCHDOG_ACTION_RECONNECT;
    }

    if (state->pending_share_count > 0) {
        int64_t unacked_elapsed_us = (now_us > state->oldest_unacked_us)
            ? (now_us - state->oldest_unacked_us)
            : 0;

        if (state->probe_sent &&
            unacked_elapsed_us >= STRATUM_ACK_RECONNECT_TIMEOUT_US &&
            rx_idle_us >= STRATUM_ACK_RECONNECT_TIMEOUT_US &&
            (now_us - state->probe_sent_us) >= STRATUM_ACK_PROBE_GRACE_US) {
            return STRATUM_WATCHDOG_ACTION_RECONNECT;
        }

        if (!state->probe_sent &&
            unacked_elapsed_us >= STRATUM_ACK_PROBE_TIMEOUT_US &&
            rx_idle_us >= STRATUM_ACK_PROBE_TIMEOUT_US) {
            return STRATUM_WATCHDOG_ACTION_PROBE;
        }
    }

    return STRATUM_WATCHDOG_ACTION_NONE;
}

int stratum_ack_watchdog_next_poll_ms(const StratumAckWatchdogState *state, int64_t now_us, int max_poll_ms)
{
    if (!state || max_poll_ms <= 0) {
        return max_poll_ms;
    }

    int64_t min_remaining_us = (int64_t)max_poll_ms * 1000LL;
    int64_t rx_ceiling_us = (state->rx_idle_timeout_us > 0)
        ? state->rx_idle_timeout_us
        : STRATUM_RX_IDLE_SLOW_TIMEOUT_US;
    int64_t rx_deadline_us = state->last_rx_us + rx_ceiling_us;
    int64_t rx_rem_us = (rx_deadline_us > now_us) ? (rx_deadline_us - now_us) : 0;
    if (rx_rem_us < min_remaining_us) {
        min_remaining_us = rx_rem_us;
    }

    if (state->pending_share_count > 0) {
        if (!state->probe_sent) {
            int64_t unacked_deadline = state->oldest_unacked_us + STRATUM_ACK_PROBE_TIMEOUT_US;
            int64_t rx_probe_deadline = state->last_rx_us + STRATUM_ACK_PROBE_TIMEOUT_US;
            int64_t probe_deadline = (unacked_deadline > rx_probe_deadline) ? unacked_deadline : rx_probe_deadline;
            int64_t rem_us = (probe_deadline > now_us) ? (probe_deadline - now_us) : 0;
            if (rem_us < min_remaining_us) {
                min_remaining_us = rem_us;
            }
        } else {
            int64_t unacked_deadline = state->oldest_unacked_us + STRATUM_ACK_RECONNECT_TIMEOUT_US;
            int64_t rx_reconn_deadline = state->last_rx_us + STRATUM_ACK_RECONNECT_TIMEOUT_US;
            int64_t grace_deadline = state->probe_sent_us + STRATUM_ACK_PROBE_GRACE_US;
            int64_t reconn_deadline = unacked_deadline;
            if (rx_reconn_deadline > reconn_deadline) {
                reconn_deadline = rx_reconn_deadline;
            }
            if (grace_deadline > reconn_deadline) {
                reconn_deadline = grace_deadline;
            }
            int64_t rem_us = (reconn_deadline > now_us) ? (reconn_deadline - now_us) : 0;
            if (rem_us < min_remaining_us) {
                min_remaining_us = rem_us;
            }
        }
    }

    int poll_ms = (int)((min_remaining_us + 999LL) / 1000LL);
    if (poll_ms < 50) {
        poll_ms = 50;
    }
    if (poll_ms > max_poll_ms) {
        poll_ms = max_poll_ms;
    }
    return poll_ms;
}

static RequestTiming* get_request_timing(int request_id) {
    if (request_id < 0 || request_timings == NULL) return NULL;
    int index = request_id % MAX_REQUEST_IDS;
    return &request_timings[index];
}

void STRATUM_V1_set_watchdog(StratumAckWatchdogState *watchdog)
{
    pthread_mutex_lock(&s_timing_mutex);
    s_active_watchdog = watchdog;
    pthread_mutex_unlock(&s_timing_mutex);
}

void STRATUM_V1_watchdog_set_coin_block_time(StratumAckWatchdogState *watchdog, uint32_t coin_block_time_s)
{
    if (!watchdog) {
        return;
    }
    pthread_mutex_lock(&s_timing_mutex);
    stratum_ack_watchdog_set_coin_block_time(watchdog, coin_block_time_s);
    pthread_mutex_unlock(&s_timing_mutex);
}

bool STRATUM_V1_watchdog_handle_probe_response(StratumAckWatchdogState *watchdog, int message_id)
{
    if (!watchdog) {
        return false;
    }
    pthread_mutex_lock(&s_timing_mutex);
    bool handled = stratum_ack_watchdog_handle_probe_response(watchdog, message_id);
    pthread_mutex_unlock(&s_timing_mutex);
    return handled;
}

void STRATUM_V1_clear_request_timings(void)
{
    pthread_mutex_lock(&s_timing_mutex);
    if (request_timings != NULL) {
        for (int i = 0; i < MAX_REQUEST_IDS; i++) {
            request_timings[i].timestamp_us = 0;
            request_timings[i].tracking = false;
        }
    }
    pthread_mutex_unlock(&s_timing_mutex);
}

float STRATUM_V1_get_response_time_ms(int request_id, int64_t receive_time_us)
{
    if (request_id < 0) return -1.0;

    pthread_mutex_lock(&s_timing_mutex);
    RequestTiming *timing = get_request_timing(request_id);
    if (!timing || !timing->tracking) {
        pthread_mutex_unlock(&s_timing_mutex);
        return -1.0;
    }

    float response_time = (receive_time_us - timing->timestamp_us) / 1000.0f;
    timing->tracking = false;
    if (s_active_watchdog != NULL) {
        stratum_ack_watchdog_record_share_ack(s_active_watchdog, request_id);
    }
    pthread_mutex_unlock(&s_timing_mutex);
    return response_time;
}

esp_transport_handle_t STRATUM_V1_transport_init(tls_mode tls, char * cert)
{
    esp_transport_handle_t transport;
    // tls_transport
    if (tls == DISABLED)
    {
        // tcp_transport
        ESP_LOGI(TAG, "TLS disabled, Using TCP transport");
        transport = esp_transport_tcp_init();
    }
    else{
        // tls_transport
        ESP_LOGI(TAG, "Using TLS transport");
        transport = esp_transport_ssl_init();
        if (transport == NULL) {
            ESP_LOGE(TAG, "Failed to initialize SSL transport");
            return NULL;
        }
        switch(tls){
            case BUNDLED_CRT:
                ESP_LOGI(TAG, "Using default cert bundle");
                esp_transport_ssl_crt_bundle_attach(transport, esp_crt_bundle_attach);
                break;
            case CUSTOM_CRT:
                ESP_LOGI(TAG, "Using custom cert");
                if (cert == NULL) {
                    ESP_LOGE(TAG, "Error: no TLS certificate");
                    return NULL;
                }
                esp_transport_ssl_set_cert_data(transport, cert, strlen(cert));
                break;
            default:
                ESP_LOGE(TAG, "Invalid TLS mode");
                esp_transport_destroy(transport);
                return NULL;
        }
    }
    return transport;
}

void STRATUM_V1_initialize_buffer()
{
    // Free any existing buffer (may be non-NULL if a previous V1 task was running)
    free(json_rpc_buffer);

    json_rpc_buffer = stratum_psram_available()
        ? heap_caps_malloc(BUFFER_SIZE, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
        : malloc(BUFFER_SIZE);
    json_rpc_buffer_size = BUFFER_SIZE;
    if (json_rpc_buffer == NULL) {
        printf("Error: Failed to allocate memory for buffer\n");
        exit(1);
    }
    memset(json_rpc_buffer, 0, BUFFER_SIZE);

    if (request_timings == NULL) {
        request_timings = stratum_psram_available()
            ? heap_caps_malloc(sizeof(RequestTiming) * MAX_REQUEST_IDS, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
            : malloc(sizeof(RequestTiming) * MAX_REQUEST_IDS);
        if (request_timings == NULL) {
            printf("Error: Failed to allocate memory for request_timings\n");
            exit(1);
        }
    }

    for (int i = 0; i < MAX_REQUEST_IDS; i++) {
        request_timings[i].timestamp_us = 0;
        request_timings[i].tracking = false;
    }
}

void cleanup_stratum_buffer()
{
    free(json_rpc_buffer);
    json_rpc_buffer = NULL;
    if (request_timings) {
        free(request_timings);
        request_timings = NULL;
    }
}

static void realloc_json_buffer(size_t len)
{
    size_t old, new;

    old = strlen(json_rpc_buffer);
    new = old + len + 1;

    if (new < json_rpc_buffer_size) {
        return;
    }

    new = new + (BUFFER_SIZE - (new % BUFFER_SIZE));
    void * new_sockbuf = stratum_psram_available()
        ? heap_caps_realloc(json_rpc_buffer, new, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
        : realloc(json_rpc_buffer, new);

    if (new_sockbuf == NULL) {
        fprintf(stderr, "Error: realloc failed in recalloc_sock()\n");
        ESP_LOGI(TAG, "Restarting System because of ERROR: realloc failed in recalloc_sock");
        vTaskDelay(1000 / portTICK_PERIOD_MS);
        esp_restart();
    }

    json_rpc_buffer = new_sockbuf;
    memset(json_rpc_buffer + old, 0, new - old);
    json_rpc_buffer_size = new;
}

char * STRATUM_V1_receive_jsonrpc_line_ex(esp_transport_handle_t transport,
                                          StratumAckWatchdogState *watchdog,
                                          stratum_get_uid_fn get_uid_fn,
                                          void *uid_ctx)
{
    if (json_rpc_buffer == NULL) {
        STRATUM_V1_initialize_buffer();
    }
    char *line = NULL;
    char recv_buffer[BUFFER_SIZE];
    int nbytes;

    while (!strstr(json_rpc_buffer, "\n")) {
        int poll_ms = TRANSPORT_TIMEOUT_MS;
        if (watchdog != NULL) {
            pthread_mutex_lock(&s_timing_mutex);
            poll_ms = stratum_ack_watchdog_next_poll_ms(watchdog, esp_timer_get_time(), TRANSPORT_TIMEOUT_MS);
            pthread_mutex_unlock(&s_timing_mutex);
        }

        memset(recv_buffer, 0, BUFFER_SIZE);
        nbytes = esp_transport_read(transport, recv_buffer, BUFFER_SIZE - 1, poll_ms);
        if (nbytes < 0) {
            const char *err_str;
            switch(nbytes) {
                case ERR_TCP_TRANSPORT_NO_MEM:
                    err_str = "No memory available";
                    break;
                case ERR_TCP_TRANSPORT_CONNECTION_FAILED:
                    err_str = "Connection failed";
                    break;
                case ERR_TCP_TRANSPORT_CONNECTION_CLOSED_BY_FIN:
                    err_str = "Connection closed by peer";
                    break;
                default:
                    err_str = "Unknown error";
                    break;
            }
            ESP_LOGE(TAG, "Error: transport read failed: %s (code: %d)", err_str, nbytes);
            if (json_rpc_buffer) {
                free(json_rpc_buffer);
                json_rpc_buffer = NULL;
            }
            return NULL;
        }
        if (nbytes > 0) {
            if (watchdog != NULL) {
                pthread_mutex_lock(&s_timing_mutex);
                stratum_ack_watchdog_record_rx(watchdog, esp_timer_get_time());
                pthread_mutex_unlock(&s_timing_mutex);
            }
            realloc_json_buffer(nbytes);
            strncat(json_rpc_buffer, recv_buffer, nbytes);
        } else if (watchdog != NULL) {
            int64_t now_us = esp_timer_get_time();
            pthread_mutex_lock(&s_timing_mutex);
            stratum_watchdog_action_t action = stratum_ack_watchdog_evaluate(watchdog, now_us);
            pthread_mutex_unlock(&s_timing_mutex);

            if (action == STRATUM_WATCHDOG_ACTION_PROBE) {
                int probe_uid = get_uid_fn ? get_uid_fn(uid_ctx) : -1;
                if (probe_uid >= 0) {
                    pthread_mutex_lock(&s_timing_mutex);
                    stratum_ack_watchdog_mark_probe_sent(watchdog, probe_uid, now_us);
                    pthread_mutex_unlock(&s_timing_mutex);

                    ESP_LOGW(TAG, "No Stratum RX/ACK for >=10s with pending share, sending mining.ping probe (id=%d)", probe_uid);
                    int ping_ret = STRATUM_V1_send_ping(transport, probe_uid);
                    if (ping_ret < 0) {
                        ESP_LOGE(TAG, "Failed to send mining.ping probe (ret=%d), aborting connection", ping_ret);
                        if (json_rpc_buffer) {
                            free(json_rpc_buffer);
                            json_rpc_buffer = NULL;
                        }
                        return NULL;
                    }
                }
            } else if (action == STRATUM_WATCHDOG_ACTION_RECONNECT) {
                pthread_mutex_lock(&s_timing_mutex);
                uint16_t pending = watchdog->pending_share_count;
                bool probe_sent = watchdog->probe_sent;
                int64_t rx_idle_ms = (now_us - watchdog->last_rx_us) / 1000LL;
                pthread_mutex_unlock(&s_timing_mutex);

                ESP_LOGE(TAG, "Stratum RX/ACK watchdog timeout (rx_idle=%lld ms, pending_shares=%u, probe_sent=%d), reconnecting",
                         (long long)rx_idle_ms, pending, probe_sent);
                if (json_rpc_buffer) {
                    free(json_rpc_buffer);
                    json_rpc_buffer = NULL;
                }
                return NULL;
            }
        }
    }

    // Extract the line
    size_t buflen = strlen(json_rpc_buffer);
    char *newline_pos = strchr(json_rpc_buffer, '\n');
    if (newline_pos) {
        size_t line_len = newline_pos - json_rpc_buffer;
        line = strndup(json_rpc_buffer, line_len);  // Copy only up to \n
        size_t remaining_len = buflen - line_len - 1;
        if (remaining_len > 0) {
            memmove(json_rpc_buffer, newline_pos + 1, remaining_len);
            json_rpc_buffer[remaining_len] = '\0';
        } else {
            json_rpc_buffer[0] = '\0';
        }
    }
    return line;
}

char * STRATUM_V1_receive_jsonrpc_line(esp_transport_handle_t transport)
{
    return STRATUM_V1_receive_jsonrpc_line_ex(transport, NULL, NULL, NULL);
}

void STRATUM_V1_reset_message(StratumApiV1Message *message)
{
    if (message->error_str) {
        free(message->error_str);
        message->error_str = NULL;
    }
    if (message->extranonce_str) {
        free(message->extranonce_str);
        message->extranonce_str = NULL;
    }
    if (message->show_message) {
        free(message->show_message);
        message->show_message = NULL;
    }
    if (message->version_string) {
        free(message->version_string);
        message->version_string = NULL;
    }
    if (message->mining_notification) {
        // mining_notification is usually handled by ownership transfer in stratum_task.c
        // but if it wasn't enqueued, we must free it here to avoid leaks.
        // In most cases where it *is* enqueued, the caller should have NULLed the pointer
        // after enqueuing.
        STRATUM_V1_free_mining_notify(message->mining_notification);
        message->mining_notification = NULL;
    }
    message->method = METHOD_UNKNOWN;
    message->message_id = -1;
    message->response_success = false;
    message->new_difficulty = 0.0;
    message->version_mask = 0;
}

static stratum_method parse_method(const cJSON *method_json)
{
    if (!method_json || !cJSON_IsString(method_json)) {
        return STRATUM_RESULT;
    }

    const char *method = method_json->valuestring;
    if (strcmp(method, "mining.notify") == 0) return MINING_NOTIFY;
    if (strcmp(method, "mining.set_difficulty") == 0) return MINING_SET_DIFFICULTY;
    if (strcmp(method, "mining.set_extranonce") == 0) return MINING_SET_EXTRANONCE;
    if (strcmp(method, "mining.set_version_mask") == 0) return MINING_SET_VERSION_MASK;
    if (strcmp(method, "client.reconnect") == 0) return CLIENT_RECONNECT;
    if (strcmp(method, "mining.ping") == 0) return MINING_PING;
    if (strcmp(method, "client.show_message") == 0) return CLIENT_SHOW_MESSAGE;
    if (strcmp(method, "client.get_version") == 0) return CLIENT_GET_VERSION;

    ESP_LOGI(TAG, "Unhandled method: %s", method);
    return METHOD_UNKNOWN;
}

static bool parse_mining_notify(cJSON *json, StratumApiV1Message *message)
{
    cJSON *params = cJSON_GetObjectItem(json, "params");
    if (!params || !cJSON_IsArray(params)) {
        ESP_LOGE(TAG, "Invalid params in mining.notify");
        return false;
    }
    int params_count = cJSON_GetArraySize(params);
    if (params_count < 8) {
        ESP_LOGE(TAG, "Not enough params in mining.notify: %d", params_count);
        return false;
    }

    mining_notify *new_work = stratum_psram_available()
        ? heap_caps_calloc(1, sizeof(mining_notify), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
        : calloc(1, sizeof(mining_notify));
    if (!new_work) {
        ESP_LOGE(TAG, "Memory allocation failed for mining_notify");
        return false;
    }

    cJSON *job_id_item = cJSON_GetArrayItem(params, 0);
    if (!job_id_item || !cJSON_IsString(job_id_item)) {
        ESP_LOGE(TAG, "Invalid job_id in mining.notify");
        free(new_work);
        return false;
    }

    new_work->job_id = strdup_psram(job_id_item->valuestring);
    new_work->prev_block_hash = strdup_psram(cJSON_GetArrayItem(params, 1)->valuestring);
    new_work->coinbase_1 = strdup_psram(cJSON_GetArrayItem(params, 2)->valuestring);
    new_work->coinbase_2 = strdup_psram(cJSON_GetArrayItem(params, 3)->valuestring);
    if (!new_work->job_id || !new_work->prev_block_hash || !new_work->coinbase_1 || !new_work->coinbase_2) {
        ESP_LOGE(TAG, "Memory allocation failed for mining_notify fields");
        STRATUM_V1_free_mining_notify(new_work);
        return false;
    }

    cJSON *merkle_branch = cJSON_GetArrayItem(params, 4);
    if (!merkle_branch || !cJSON_IsArray(merkle_branch)) {
        ESP_LOGE(TAG, "Invalid merkle_branch in mining.notify");
        STRATUM_V1_free_mining_notify(new_work);
        return false;
    }
    new_work->n_merkle_branches = cJSON_GetArraySize(merkle_branch);
    if (new_work->n_merkle_branches > MAX_MERKLE_BRANCHES) {
        ESP_LOGE(TAG, "Too many Merkle branches: %zu", new_work->n_merkle_branches);
        STRATUM_V1_free_mining_notify(new_work);
        return false;
    }
    if (new_work->n_merkle_branches > 0) {
        size_t branches_size = HASH_SIZE * new_work->n_merkle_branches;
        new_work->merkle_branches = stratum_psram_available()
            ? heap_caps_malloc(branches_size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
            : malloc(branches_size);
        if (!new_work->merkle_branches) {
            ESP_LOGE(TAG, "Memory allocation failed for merkle_branches");
            STRATUM_V1_free_mining_notify(new_work);
            return false;
        }
        for (size_t i = 0; i < new_work->n_merkle_branches; i++) {
            hex2bin(cJSON_GetArrayItem(merkle_branch, i)->valuestring, new_work->merkle_branches + HASH_SIZE * i, HASH_SIZE);
        }
    } else {
        new_work->merkle_branches = NULL;
    }

    new_work->version = strtoul(cJSON_GetArrayItem(params, 5)->valuestring, NULL, 16);
    new_work->target = strtoul(cJSON_GetArrayItem(params, 6)->valuestring, NULL, 16);
    new_work->ntime = strtoul(cJSON_GetArrayItem(params, 7)->valuestring, NULL, 16);

    // params can be variable length
    int paramsLength = cJSON_GetArraySize(params);
    int value = cJSON_IsTrue(cJSON_GetArrayItem(params, paramsLength - 1));
    new_work->clean_jobs = value;

    message->mining_notification = new_work;
    ESP_LOGD(TAG, "Parsed mining.notify: job_id=%s, clean_jobs=%d", new_work->job_id, new_work->clean_jobs);
    return true;
}

static bool parse_set_difficulty(cJSON *json, StratumApiV1Message *message)
{
    cJSON *params = cJSON_GetObjectItem(json, "params");
    if (!params || !cJSON_IsArray(params) || cJSON_GetArraySize(params) == 0) {
        ESP_LOGE(TAG, "Invalid params for set_difficulty");
        return false;
    }
    cJSON *difficulty = cJSON_GetArrayItem(params, 0);
    if (!difficulty || !cJSON_IsNumber(difficulty)) {
        ESP_LOGE(TAG, "Invalid difficulty value in set_difficulty");
        return false;
    }
    message->new_difficulty = difficulty->valuedouble;
    ESP_LOGI(TAG, "Set pool difficulty: %.2f", message->new_difficulty);
    return true;
}

static bool parse_set_version_mask(cJSON *json, StratumApiV1Message *message)
{
    cJSON *params = cJSON_GetObjectItem(json, "params");
    if (!params || !cJSON_IsArray(params) || cJSON_GetArraySize(params) == 0) {
        ESP_LOGE(TAG, "Invalid params for set_version_mask");
        return false;
    }
    cJSON *mask = cJSON_GetArrayItem(params, 0);
    if (!mask || !cJSON_IsString(mask)) {
        ESP_LOGE(TAG, "Invalid version mask in set_version_mask");
        return false;
    }
    message->version_mask = strtoul(mask->valuestring, NULL, 16);
    ESP_LOGI(TAG, "Set version mask: %08lx", message->version_mask);
    return true;
}

static bool parse_set_extranonce(cJSON *json, StratumApiV1Message *message)
{
    cJSON *params = cJSON_GetObjectItem(json, "params");
    if (!params || !cJSON_IsArray(params) || cJSON_GetArraySize(params) < 2) {
        ESP_LOGE(TAG, "Invalid params for set_extranonce");
        return false;
    }
    cJSON *extranonce1 = cJSON_GetArrayItem(params, 0);
    cJSON *extranonce2_size = cJSON_GetArrayItem(params, 1);
    if (!extranonce1 || !extranonce2_size || !cJSON_IsString(extranonce1) || !cJSON_IsNumber(extranonce2_size)) {
        ESP_LOGE(TAG, "Invalid extranonce data in set_extranonce");
        return false;
    }
    if (message->extranonce_str) free(message->extranonce_str);
    message->extranonce_str = strdup(extranonce1->valuestring);
    
    int extranonce_2_len = extranonce2_size->valueint;
    if (extranonce_2_len > MAX_EXTRANONCE_2_LEN) {
        ESP_LOGW(TAG, "Extranonce_2_len %d exceeds maximum %d, clamping to maximum",
                 extranonce_2_len, MAX_EXTRANONCE_2_LEN);
        extranonce_2_len = MAX_EXTRANONCE_2_LEN;
    }
    message->extranonce_2_len = extranonce_2_len;
    ESP_LOGI(TAG, "Set extranonce: %s, size: %d", message->extranonce_str, message->extranonce_2_len);
    return true;
}

static bool parse_show_message(cJSON *json, StratumApiV1Message *message)
{
    cJSON *params = cJSON_GetObjectItem(json, "params");
    if (!params || !cJSON_IsArray(params) || cJSON_GetArraySize(params) == 0) {
        ESP_LOGE(TAG, "Invalid params for show_message");
        return false;
    }
    cJSON *msg = cJSON_GetArrayItem(params, 0);
    if (!msg || !cJSON_IsString(msg)) {
        ESP_LOGE(TAG, "Invalid message in show_message");
        return false;
    }
    if (message->show_message) free(message->show_message);
    message->show_message = strdup(msg->valuestring);
    
    size_t msg_len = strlen(message->show_message);
    if (msg_len > MAX_POOL_MESSAGE_LEN) {
        char capped_msg[MAX_POOL_MESSAGE_LEN + 1];
        strncpy(capped_msg, message->show_message, MAX_POOL_MESSAGE_LEN);
        capped_msg[MAX_POOL_MESSAGE_LEN] = '\0';
        ESP_LOGI(TAG, "Pool message: %s...", capped_msg);
    } else {
        ESP_LOGI(TAG, "Pool message: %s", message->show_message);
    }
    return true;
}

static bool parse_get_version(cJSON *json, StratumApiV1Message *message)
{
    if (message->version_string) free(message->version_string);
    message->version_string = strdup("unknown");
    ESP_LOGI(TAG, "Get version requested");
    return true;
}

static bool parse_subscribe_result(cJSON *json, StratumApiV1Message *message)
{
    cJSON *result = cJSON_GetObjectItem(json, "result");
    cJSON *extranonce = cJSON_GetArrayItem(result, 1);
    cJSON *extranonce2_len = cJSON_GetArrayItem(result, 2);
    if (!extranonce || !extranonce2_len || !cJSON_IsString(extranonce) || !cJSON_IsNumber(extranonce2_len)) {
        ESP_LOGE(TAG, "Invalid extranonce data in subscribe result");
        return false;
    }

    if (message->extranonce_str) free(message->extranonce_str);
    message->extranonce_str = strdup(extranonce->valuestring);
    
    int extranonce_2_len = extranonce2_len->valueint;
    if (extranonce_2_len > MAX_EXTRANONCE_2_LEN) {
        ESP_LOGW(TAG, "Extranonce_2_len %d exceeds maximum %d, clamping to maximum", 
                 extranonce_2_len, MAX_EXTRANONCE_2_LEN);
        extranonce_2_len = MAX_EXTRANONCE_2_LEN;
    }
    message->extranonce_2_len = extranonce_2_len;
    message->response_success = true;
    ESP_LOGI(TAG, "Subscribe result: extranonce=%s, extranonce2_len=%d",
             message->extranonce_str, message->extranonce_2_len);
    return true;
}

static bool parse_configure_result(cJSON *json, StratumApiV1Message *message)
{
    cJSON *result = cJSON_GetObjectItem(json, "result");
    cJSON *version_rolling = cJSON_GetObjectItem(result, "version-rolling");
    cJSON *mask = cJSON_GetObjectItem(result, "version-rolling.mask");
    if (!version_rolling || !cJSON_IsTrue(version_rolling) || !mask || !cJSON_IsString(mask)) {
        ESP_LOGE(TAG, "Invalid configure result fields");
        return false;
    }
    message->version_mask = strtoul(mask->valuestring, NULL, 16);
    message->response_success = true;
    ESP_LOGI(TAG, "Configure result: version_mask=%08lx", message->version_mask);
    return true;
}

static bool parse_result(cJSON *json, StratumApiV1Message *message)
{
    cJSON *result = cJSON_GetObjectItem(json, "result");
    cJSON *error = cJSON_GetObjectItem(json, "error");
    cJSON *reject_reason = cJSON_GetObjectItem(json, "reject-reason");

    message->method = STRATUM_RESULT;

    // Handle error array format: [code, message, extra]
    if (error && cJSON_IsArray(error) && cJSON_GetArraySize(error) >= 2) {
        cJSON *error_msg = cJSON_GetArrayItem(error, 1);
        if (cJSON_IsString(error_msg)) {
            message->response_success = false;
            if (message->error_str) free(message->error_str);
            message->error_str = strdup(error_msg->valuestring);
            ESP_LOGI(TAG, "Result failed: %s", message->error_str);
            return true;
        }
    } else if (error && cJSON_IsString(error)) {
        message->response_success = false;
        if (message->error_str) free(message->error_str);
        message->error_str = strdup(error->valuestring);
        ESP_LOGI(TAG, "Result failed: %s", message->error_str);
        return true;
    } else if (error && cJSON_IsObject(error)) {
        cJSON *error_msg = cJSON_GetObjectItem(error, "message");
        if (error_msg && cJSON_IsString(error_msg)) {
            message->response_success = false;
            if (message->error_str) free(message->error_str);
            message->error_str = strdup(error_msg->valuestring);
            ESP_LOGI(TAG, "Result failed: %s", message->error_str);
            return true;
        }
    }

    // Handle null result or non-null error
    if ((!result || cJSON_IsNull(result)) && (error && !cJSON_IsNull(error))) {
        message->response_success = false;
        if (message->error_str) free(message->error_str);
        message->error_str = reject_reason && cJSON_IsString(reject_reason)
            ? strdup(reject_reason->valuestring)
            : strdup("unknown");
        ESP_LOGI(TAG, "Result failed: %s", message->error_str);
        return true;
    }

    // Handle boolean result
    if (cJSON_IsBool(result)) {
        message->response_success = cJSON_IsTrue(result);
        if (!message->response_success) {
            if (message->error_str) free(message->error_str);
            message->error_str = reject_reason && cJSON_IsString(reject_reason)
                ? strdup(reject_reason->valuestring)
                : strdup("unknown");
            ESP_LOGI(TAG, "Result failed: %s", message->error_str);
        } else {
            ESP_LOGI(TAG, "Result success");
        }
        return true;
    }

    // Handle subscribe result
    if (cJSON_IsArray(result) && cJSON_GetArraySize(result) >= 3) {
        message->method = STRATUM_RESULT_SUBSCRIBE;
        return parse_subscribe_result(json, message);
    }

    // Handle configure result
    if (cJSON_IsObject(result) && cJSON_GetObjectItem(result, "version-rolling")) {
        message->method = STRATUM_RESULT_CONFIGURE;
        return parse_configure_result(json, message);
    }

    ESP_LOGI(TAG, "Unhandled result format");
    return false;
}

bool STRATUM_V1_parse(StratumApiV1Message *message, const char *stratum_json)
{
    STRATUM_V1_reset_message(message);

    ESP_LOGD(TAG, "rx: %s", stratum_json); // debug incoming stratum messages

    cJSON *json = cJSON_Parse(stratum_json);
    if (!json) {
        ESP_LOGE(TAG, "JSON parse failed: %s", stratum_json);
        message->method = METHOD_UNKNOWN;
        return false;
    }

    // Parse message ID
    cJSON *id_json = cJSON_GetObjectItem(json, "id");
    if (id_json && cJSON_IsNumber(id_json)) {
        message->message_id = id_json->valueint;
    }

    // Parse method or result
    cJSON *method_json = cJSON_GetObjectItem(json, "method");
    message->method = parse_method(method_json);

    bool result = false;
    // Handle requests or results
    switch (message->method) {
        case STRATUM_RESULT:
            result = parse_result(json, message);
            break;
        case MINING_NOTIFY:
            result = parse_mining_notify(json, message);
            break;
        case MINING_SET_DIFFICULTY:
            result = parse_set_difficulty(json, message);
            break;
        case MINING_SET_VERSION_MASK:
            result = parse_set_version_mask(json, message);
            break;
        case MINING_SET_EXTRANONCE:
            result = parse_set_extranonce(json, message);
            break;
        case CLIENT_RECONNECT:
            ESP_LOGI(TAG, "Received client.reconnect");
            result = true;
            break;
        case MINING_PING:
            ESP_LOGI(TAG, "Received mining.ping");
            result = true;
            break;
        case CLIENT_SHOW_MESSAGE:
            result = parse_show_message(json, message);
            break;
        case CLIENT_GET_VERSION:
            result = parse_get_version(json, message);
            break;
        case METHOD_UNKNOWN:
            break;
        default:
            ESP_LOGI(TAG, "No handler for method: %d", message->method);
            break;
    }

    cJSON_Delete(json);
    return result;
}

void STRATUM_V1_free_mining_notify(mining_notify * params)
{
    free(params->job_id);
    free(params->prev_block_hash);
    free(params->coinbase_1);
    free(params->coinbase_2);
    free(params->merkle_branches);
    free(params);
}

static int stratum_tx_write(esp_transport_handle_t transport, const char *msg)
{
    pthread_mutex_lock(&s_tx_mutex);
    int ret = esp_transport_write(transport, msg, strlen(msg), TRANSPORT_TIMEOUT_MS);
    pthread_mutex_unlock(&s_tx_mutex);
    return ret;
}

static void stamp_tx_locked(int request_id, uint64_t timestamp_us)
{
    if (request_id >= 1) {
        RequestTiming *timing = get_request_timing(request_id);
        if (timing) {
            timing->timestamp_us = timestamp_us;
            timing->tracking = true;
        }
    }
}

static void debug_stratum_tx(const char * msg)
{
    char *newline = strchr(msg, '\n');
    if (newline) {
        ESP_LOGI(TAG, "tx: %.*s", (int)(newline - msg), msg);
    } else {
        ESP_LOGI(TAG, "tx: %s", msg);
    }
}

int STRATUM_V1_subscribe(esp_transport_handle_t transport, int send_uid, const char * model)
{
    // Subscribe
    char subscribe_msg[BUFFER_SIZE];
    const esp_app_desc_t *app_desc = esp_app_get_description();
    const char *version = app_desc->version;	
    snprintf(subscribe_msg, sizeof(subscribe_msg),
        "{\"id\":%d,\"method\":\"mining.subscribe\",\"params\":[\"bitaxe/%s/%s\"]}\n",
        send_uid, model, version);
    debug_stratum_tx(subscribe_msg);

    return stratum_tx_write(transport, subscribe_msg);
}

int STRATUM_V1_suggest_difficulty(esp_transport_handle_t transport, int send_uid, uint32_t difficulty)
{
    char difficulty_msg[BUFFER_SIZE];
    snprintf(difficulty_msg, sizeof(difficulty_msg),
        "{\"id\":%d,\"method\":\"mining.suggest_difficulty\",\"params\":[%ld]}\n",
        send_uid, difficulty);
    debug_stratum_tx(difficulty_msg);

    return stratum_tx_write(transport, difficulty_msg);
}

int STRATUM_V1_extranonce_subscribe(esp_transport_handle_t transport, int send_uid)
{
    char extranonce_msg[BUFFER_SIZE];
    snprintf(extranonce_msg, sizeof(extranonce_msg),
        "{\"id\":%d,\"method\":\"mining.extranonce.subscribe\",\"params\":[]}\n",
        send_uid);
    debug_stratum_tx(extranonce_msg);

    return stratum_tx_write(transport, extranonce_msg);
}

int STRATUM_V1_authorize(esp_transport_handle_t transport, int send_uid, const char * username, const char * pass)
{
    char authorize_msg[BUFFER_SIZE];
    snprintf(authorize_msg, sizeof(authorize_msg),
        "{\"id\":%d,\"method\":\"mining.authorize\",\"params\":[\"%s\",\"%s\"]}\n",
        send_uid, username, pass);
    debug_stratum_tx(authorize_msg);

    return stratum_tx_write(transport, authorize_msg);
}

int STRATUM_V1_pong(esp_transport_handle_t transport, int message_id)
{
    char pong_msg[BUFFER_SIZE];
    snprintf(pong_msg, sizeof(pong_msg),
        "{\"id\":%d,\"method\":\"pong\",\"params\":[]}\n",
        message_id);
    debug_stratum_tx(pong_msg);
    
    return stratum_tx_write(transport, pong_msg);
}

int STRATUM_V1_send_ping(esp_transport_handle_t transport, int send_uid)
{
    char ping_msg[BUFFER_SIZE];
    snprintf(ping_msg, sizeof(ping_msg),
        "{\"id\":%d,\"method\":\"mining.ping\",\"params\":[]}\n",
        send_uid);
    debug_stratum_tx(ping_msg);

    return stratum_tx_write(transport, ping_msg);
}

int STRATUM_V1_send_version(esp_transport_handle_t transport, int message_id)
{
    char version_msg[BUFFER_SIZE];
    const esp_app_desc_t *app_desc = esp_app_get_description();
    const char *version = app_desc->version;
    snprintf(version_msg, sizeof(version_msg),
        "{\"id\":%d,\"result\":\"%s\",\"error\":null}\n",
        message_id, version);
    debug_stratum_tx(version_msg);
    
    return stratum_tx_write(transport, version_msg);
}

/// @param transport Transport to write to
/// @param send_uid Message ID
/// @param username The client’s user name.
/// @param job_id The job ID for the work being submitted.
/// @param extranonce_2 The hex-encoded value of extra nonce 2.
/// @param ntime The hex-encoded time value use in the block header.
/// @param nonce The hex-encoded nonce value to use in the block header.
/// @param version_bits The hex-encoded version bits set by miner (BIP310).
/// @param out_sent_time_us Pointer to store the time when the share was sent.
int STRATUM_V1_submit_share(esp_transport_handle_t transport, int send_uid, const char * username, const char * job_id,
                            const char * extranonce_2, const uint32_t ntime,
                            const uint32_t nonce, const uint32_t version_bits, uint64_t *out_sent_time_us)
{
    char submit_msg[BUFFER_SIZE];
    snprintf(submit_msg, sizeof(submit_msg),
        "{\"id\":%d,\"method\":\"mining.submit\",\"params\":[\"%s\",\"%s\",\"%s\",\"%08lx\",\"%08lx\",\"%08lx\"]}\n",
        send_uid, username, job_id, extranonce_2, ntime, nonce, version_bits);

    int ret = stratum_tx_write(transport, submit_msg);

    uint64_t now = esp_timer_get_time();
    if (out_sent_time_us) {
        *out_sent_time_us = now;
    }

    debug_stratum_tx(submit_msg);

    if (ret >= 0) {
        pthread_mutex_lock(&s_timing_mutex);
        stamp_tx_locked(send_uid, now);
        if (s_active_watchdog != NULL) {
            stratum_ack_watchdog_record_share_tx(s_active_watchdog, send_uid, (int64_t)now);
        }
        pthread_mutex_unlock(&s_timing_mutex);
    }

    return ret;
}

int STRATUM_V1_configure_version_rolling(esp_transport_handle_t transport, int send_uid, uint32_t * version_mask)
{
    char configure_msg[BUFFER_SIZE];
    snprintf(configure_msg, sizeof(configure_msg),
        "{\"id\":%d,\"method\":\"mining.configure\",\"params\":[[\"version-rolling\"],{\"version-rolling.mask\":\"ffffffff\"}]}\n",
        send_uid);
    debug_stratum_tx(configure_msg);

    return stratum_tx_write(transport, configure_msg);
}
