#include "unity.h"
#include "stratum_api.h"

#include <stdint.h>

static int64_t sec_to_us(int64_t sec)
{
    return sec * 1000000LL;
}

TEST_CASE("watchdog triggers probe at 10s and reconnect at 15s on silent stall", "[stratum_watchdog]")
{
    StratumAckWatchdogState wd;
    stratum_ack_watchdog_init(&wd, sec_to_us(100), 600);

    TEST_ASSERT_EQUAL_INT(-1, wd.probe_request_id);
    TEST_ASSERT_FALSE(wd.probe_sent);
    TEST_ASSERT_EQUAL_UINT16(0, wd.pending_share_count);

    // Submit a share at t=100s
    stratum_ack_watchdog_record_share_tx(&wd, 42, sec_to_us(100));
    TEST_ASSERT_EQUAL_UINT16(1, wd.pending_share_count);
    TEST_ASSERT_TRUE(wd.oldest_unacked_us == sec_to_us(100));

    // Before 10s: no action
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(109)));

    // At 10s: send probe
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_PROBE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(110)));
    stratum_ack_watchdog_mark_probe_sent(&wd, 43, sec_to_us(110));
    TEST_ASSERT_TRUE(wd.probe_sent);
    TEST_ASSERT_EQUAL_INT(43, wd.probe_request_id);

    // Between 10s and 15s: wait for probe response
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(114)));

    // At 15s: abort and reconnect
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_RECONNECT, stratum_ack_watchdog_evaluate(&wd, sec_to_us(115)));
}

TEST_CASE("watchdog resets on probe reply including Unknown method without polluting timing", "[stratum_watchdog]")
{
    STRATUM_V1_initialize_buffer();

    StratumAckWatchdogState wd;
    stratum_ack_watchdog_init(&wd, sec_to_us(0), 600);
    stratum_ack_watchdog_record_share_tx(&wd, 10, sec_to_us(0));

    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_PROBE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(10)));
    stratum_ack_watchdog_mark_probe_sent(&wd, 11, sec_to_us(10));

    // Pool responds to mining.ping with JSON-RPC error "Unknown method" at t=12s
    const char *probe_err_json = "{\"id\":11,\"result\":null,\"error\":[-1,\"Unknown method\",null]}";
    StratumApiV1Message msg = {0};
    TEST_ASSERT_TRUE(STRATUM_V1_parse(&msg, probe_err_json));
    TEST_ASSERT_EQUAL(STRATUM_RESULT, msg.method);
    TEST_ASSERT_EQUAL_INT(11, msg.message_id);
    TEST_ASSERT_FALSE(msg.response_success);

    // RX updates last_rx_us and clears probe_sent while keeping probe_request_id for message matching
    stratum_ack_watchdog_record_rx(&wd, sec_to_us(12));
    TEST_ASSERT_FALSE(wd.probe_sent);
    TEST_ASSERT_TRUE(wd.last_rx_us == sec_to_us(12));

    // Caller consumes probe response so it is not treated as a rejected share or setup error
    TEST_ASSERT_TRUE(stratum_ack_watchdog_handle_probe_response(&wd, msg.message_id));
    TEST_ASSERT_EQUAL_INT(-1, wd.probe_request_id);
    TEST_ASSERT_FALSE(stratum_ack_watchdog_handle_probe_response(&wd, 10));

    // Probe UID was never passed to stamp_tx, so response time tracking is inactive
    TEST_ASSERT_FLOAT_WITHIN(0.01f, -1.0f, STRATUM_V1_get_response_time_ms(11, sec_to_us(12)));

    // At t=15s (only 3s after RX at 12s), watchdog must NOT reconnect
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(15)));

    STRATUM_V1_reset_message(&msg);
}

TEST_CASE("watchdog keeps probe_request_id across intervening notify before probe reply arrives", "[stratum_watchdog]")
{
    StratumAckWatchdogState wd;
    stratum_ack_watchdog_init(&wd, sec_to_us(0), 600);
    stratum_ack_watchdog_record_share_tx(&wd, 20, sec_to_us(0));

    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_PROBE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(10)));
    stratum_ack_watchdog_mark_probe_sent(&wd, 21, sec_to_us(10));

    // Unrelated RX (e.g. mining.notify) arrives at t=11s before probe reply
    stratum_ack_watchdog_record_rx(&wd, sec_to_us(11));
    TEST_ASSERT_FALSE(wd.probe_sent);

    // Delayed probe reply arrives at t=11.1s and still matches probe_request_id=21
    TEST_ASSERT_TRUE(stratum_ack_watchdog_handle_probe_response(&wd, 21));
    TEST_ASSERT_EQUAL_INT(-1, wd.probe_request_id);
}

TEST_CASE("watchdog tracks oldest_unacked_us across multiple pending shares", "[stratum_watchdog]")
{
    StratumAckWatchdogState wd;
    stratum_ack_watchdog_init(&wd, sec_to_us(0), 600);

    stratum_ack_watchdog_record_share_tx(&wd, 1, sec_to_us(1));
    stratum_ack_watchdog_record_share_tx(&wd, 2, sec_to_us(5));
    TEST_ASSERT_EQUAL_UINT16(2, wd.pending_share_count);
    TEST_ASSERT_TRUE(wd.oldest_unacked_us == sec_to_us(1));

    // Share 1 is ACKed at t=6s; share 2 from t=5s remains oldest unacked
    stratum_ack_watchdog_record_rx(&wd, sec_to_us(6));
    stratum_ack_watchdog_record_share_ack(&wd, 1);
    TEST_ASSERT_EQUAL_UINT16(1, wd.pending_share_count);
    TEST_ASSERT_TRUE(wd.oldest_unacked_us == sec_to_us(5));

    // At t=15s: unacked=10s, rx_idle=9s (<10s) -> wait
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(15)));

    // At t=16s: unacked=11s (>=10s), rx_idle=10s (>=10s) -> PROBE
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_PROBE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(16)));
    stratum_ack_watchdog_mark_probe_sent(&wd, 3, sec_to_us(16));

    // Share 2 is ACKed at t=18s -> pending clears
    stratum_ack_watchdog_record_rx(&wd, sec_to_us(18));
    stratum_ack_watchdog_record_share_ack(&wd, 2);
    TEST_ASSERT_EQUAL_UINT16(0, wd.pending_share_count);
    TEST_ASSERT_TRUE(wd.oldest_unacked_us == 0);
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(25)));
}

TEST_CASE("watchdog enforces coin-aware RX idle ceiling without pending shares", "[stratum_watchdog]")
{
    StratumAckWatchdogState fast_wd;
    stratum_ack_watchdog_init(&fast_wd, sec_to_us(0), 15);
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&fast_wd, sec_to_us(59)));
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_RECONNECT, stratum_ack_watchdog_evaluate(&fast_wd, sec_to_us(60)));

    StratumAckWatchdogState boundary_fast_wd;
    stratum_ack_watchdog_init(&boundary_fast_wd, sec_to_us(0), 60);
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&boundary_fast_wd, sec_to_us(59)));
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_RECONNECT, stratum_ack_watchdog_evaluate(&boundary_fast_wd, sec_to_us(60)));

    StratumAckWatchdogState slow_wd;
    stratum_ack_watchdog_init(&slow_wd, sec_to_us(0), 600);
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&slow_wd, sec_to_us(60)));
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&slow_wd, sec_to_us(179)));
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_RECONNECT, stratum_ack_watchdog_evaluate(&slow_wd, sec_to_us(180)));
}

TEST_CASE("watchdog delayed evaluation still probes before reconnecting", "[stratum_watchdog]")
{
    StratumAckWatchdogState wd;
    stratum_ack_watchdog_init(&wd, sec_to_us(0), 600);
    stratum_ack_watchdog_record_share_tx(&wd, 1, sec_to_us(0));

    // Even if first evaluation happens at t=16s, probe must run first with 5s grace window
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_PROBE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(16)));
    stratum_ack_watchdog_mark_probe_sent(&wd, 2, sec_to_us(16));

    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(17)));
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_NONE, stratum_ack_watchdog_evaluate(&wd, sec_to_us(20)));
    TEST_ASSERT_EQUAL(STRATUM_WATCHDOG_ACTION_RECONNECT, stratum_ack_watchdog_evaluate(&wd, sec_to_us(21)));
}
