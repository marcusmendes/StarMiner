#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

#include "stratum_api.h"
#include "unity.h"
#include "work_queue.h"

typedef struct {
    int id;
    bool clean;
} mock_work_item_t;

static int s_mock_free_count = 0;
static int s_freed_ids[16];

static void mock_free_item(void *ptr)
{
    mock_work_item_t *item = (mock_work_item_t *)ptr;
    if (s_mock_free_count < 16) {
        s_freed_ids[s_mock_free_count] = item->id;
    }
    s_mock_free_count++;
    free(item);
}

static bool mock_is_clean(const void *ptr)
{
    const mock_work_item_t *item = (const mock_work_item_t *)ptr;
    return item != NULL && item->clean;
}

static mock_work_item_t *make_mock_item(int id, bool clean)
{
    mock_work_item_t *item = (mock_work_item_t *)malloc(sizeof(mock_work_item_t));
    TEST_ASSERT_NOT_NULL(item);
    item->id = id;
    item->clean = clean;
    return item;
}

static bool notify_is_clean(const void *ptr)
{
    const mining_notify *n = (const mining_notify *)ptr;
    return n != NULL && n->clean_jobs;
}

static mining_notify *make_notify_item(const char *job_id, bool clean)
{
    mining_notify *n = (mining_notify *)calloc(1, sizeof(mining_notify));
    TEST_ASSERT_NOT_NULL(n);
    n->job_id = strdup(job_id);
    n->prev_block_hash = strdup("0000");
    n->coinbase_1 = strdup("01");
    n->coinbase_2 = strdup("02");
    n->clean_jobs = clean;
    return n;
}

TEST_CASE("queue_dequeue_latest_timeout coalesces burst and preserves clean_jobs from earliest item", "[work_queue]")
{
    work_queue q;
    queue_init(&q);
    q.free_fn = mock_free_item;
    s_mock_free_count = 0;
    memset(s_freed_ids, 0, sizeof(s_freed_ids));

    queue_enqueue(&q, make_mock_item(1, true));
    queue_enqueue(&q, make_mock_item(2, false));
    queue_enqueue(&q, make_mock_item(3, false));

    bool any_clean = false;
    mock_work_item_t *latest = (mock_work_item_t *)queue_dequeue_latest_timeout(&q, 50, mock_is_clean, &any_clean);

    TEST_ASSERT_NOT_NULL(latest);
    TEST_ASSERT_EQUAL_INT(3, latest->id);
    TEST_ASSERT_TRUE(any_clean);
    TEST_ASSERT_EQUAL_INT(2, s_mock_free_count);
    TEST_ASSERT_EQUAL_INT(1, s_freed_ids[0]);
    TEST_ASSERT_EQUAL_INT(2, s_freed_ids[1]);
    TEST_ASSERT_EQUAL_INT(0, q.count);

    free(latest);
}

TEST_CASE("queue_dequeue_latest_timeout preserves clean_jobs from middle item and clears false burst", "[work_queue]")
{
    work_queue q;
    queue_init(&q);
    q.free_fn = mock_free_item;
    s_mock_free_count = 0;

    queue_enqueue(&q, make_mock_item(10, false));
    queue_enqueue(&q, make_mock_item(11, true));
    queue_enqueue(&q, make_mock_item(12, false));

    bool any_clean = false;
    mock_work_item_t *latest = (mock_work_item_t *)queue_dequeue_latest_timeout(&q, 0, mock_is_clean, &any_clean);
    TEST_ASSERT_NOT_NULL(latest);
    TEST_ASSERT_EQUAL_INT(12, latest->id);
    TEST_ASSERT_TRUE(any_clean);
    TEST_ASSERT_EQUAL_INT(2, s_mock_free_count);
    free(latest);

    s_mock_free_count = 0;
    queue_enqueue(&q, make_mock_item(20, false));
    queue_enqueue(&q, make_mock_item(21, false));

    latest = (mock_work_item_t *)queue_dequeue_latest_timeout(&q, 0, mock_is_clean, &any_clean);
    TEST_ASSERT_NOT_NULL(latest);
    TEST_ASSERT_EQUAL_INT(21, latest->id);
    TEST_ASSERT_FALSE(any_clean);
    TEST_ASSERT_EQUAL_INT(1, s_mock_free_count);
    free(latest);
}

TEST_CASE("queue_dequeue_latest_timeout handles empty timeout and mining_notify free_fn", "[work_queue]")
{
    work_queue q;
    queue_init(&q);
    q.free_fn = (void (*)(void *))STRATUM_V1_free_mining_notify;

    bool any_clean = true;
    void *empty = queue_dequeue_latest_timeout(&q, 5, notify_is_clean, &any_clean);
    TEST_ASSERT_NULL(empty);
    TEST_ASSERT_FALSE(any_clean);

    queue_enqueue(&q, make_notify_item("job_a", true));
    queue_enqueue(&q, make_notify_item("job_b", false));
    queue_enqueue(&q, make_notify_item("job_c", false));

    mining_notify *latest = (mining_notify *)queue_dequeue_latest_timeout(&q, 10, notify_is_clean, &any_clean);
    TEST_ASSERT_NOT_NULL(latest);
    TEST_ASSERT_EQUAL_STRING("job_c", latest->job_id);
    TEST_ASSERT_TRUE(any_clean);
    TEST_ASSERT_EQUAL_INT(0, q.count);

    STRATUM_V1_free_mining_notify(latest);
}
