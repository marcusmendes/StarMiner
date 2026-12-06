#include "work_queue.h"
#include "esp_log.h"
#include <stdlib.h>
#include <time.h>
#include <errno.h>

void queue_init(work_queue *queue)
{
    queue->head = 0;
    queue->tail = 0;
    queue->count = 0;
    queue->free_fn = NULL;
    pthread_mutex_init(&queue->lock, NULL);
    pthread_cond_init(&queue->not_empty, NULL);
    pthread_cond_init(&queue->not_full, NULL);
}

void queue_enqueue(work_queue *queue, void *new_work)
{
    pthread_mutex_lock(&queue->lock);

    while (queue->count == QUEUE_SIZE)
    {
        pthread_cond_wait(&queue->not_full, &queue->lock);
    }

    queue->buffer[queue->tail] = new_work;
    queue->tail = (queue->tail + 1) % QUEUE_SIZE;
    queue->count++;

    pthread_cond_signal(&queue->not_empty);
    pthread_mutex_unlock(&queue->lock);
}

void *queue_dequeue(work_queue *queue)
{
    pthread_mutex_lock(&queue->lock);

    while (queue->count == 0)
    {
        pthread_cond_wait(&queue->not_empty, &queue->lock);
    }

    void *next_work = queue->buffer[queue->head];
    queue->head = (queue->head + 1) % QUEUE_SIZE;
    queue->count--;

    pthread_cond_signal(&queue->not_full);
    pthread_mutex_unlock(&queue->lock);

    return next_work;
}

static bool queue_wait_not_empty_locked(work_queue *queue, int timeout_ms)
{
    if (queue->count == 0 && timeout_ms <= 0) {
        return false;
    }

    struct timespec timeout_time;
    if (queue->count == 0) {
        clock_gettime(CLOCK_REALTIME, &timeout_time);

        // Add timeout_ms milliseconds to current time
        timeout_time.tv_sec += timeout_ms / 1000;
        timeout_time.tv_nsec += (timeout_ms % 1000) * 1000000L;

        // Handle nanosecond overflow
        if (timeout_time.tv_nsec >= 1000000000L) {
            timeout_time.tv_sec += 1;
            timeout_time.tv_nsec -= 1000000000L;
        }
    }

    while (queue->count == 0)
    {
        int result = pthread_cond_timedwait(&queue->not_empty, &queue->lock, &timeout_time);
        if (result == ETIMEDOUT && queue->count == 0) {
            return false;
        }
    }

    return true;
}

static void queue_free_item(work_queue *queue, void *item)
{
    if (!item) {
        return;
    }
    if (queue->free_fn) {
        queue->free_fn(item);
    } else {
        free(item);
    }
}

void *queue_dequeue_timeout(work_queue *queue, int timeout_ms)
{
    pthread_mutex_lock(&queue->lock);

    if (!queue_wait_not_empty_locked(queue, timeout_ms)) {
        pthread_mutex_unlock(&queue->lock);
        return NULL;
    }

    void *next_work = queue->buffer[queue->head];
    queue->head = (queue->head + 1) % QUEUE_SIZE;
    queue->count--;

    pthread_cond_signal(&queue->not_full);
    pthread_mutex_unlock(&queue->lock);

    return next_work;
}

void *queue_dequeue_latest_timeout(work_queue *queue, int timeout_ms,
                                   bool (*is_clean_fn)(const void *),
                                   bool *out_any_clean)
{
    if (out_any_clean) {
        *out_any_clean = false;
    }

    pthread_mutex_lock(&queue->lock);

    if (!queue_wait_not_empty_locked(queue, timeout_ms)) {
        pthread_mutex_unlock(&queue->lock);
        return NULL;
    }

    void *latest = queue->buffer[queue->head];
    queue->head = (queue->head + 1) % QUEUE_SIZE;
    queue->count--;
    bool any_clean = (is_clean_fn != NULL) ? is_clean_fn(latest) : false;

    while (queue->count > 0) {
        queue_free_item(queue, latest);
        latest = queue->buffer[queue->head];
        queue->head = (queue->head + 1) % QUEUE_SIZE;
        queue->count--;
        if (is_clean_fn != NULL && is_clean_fn(latest)) {
            any_clean = true;
        }
    }

    if (out_any_clean) {
        *out_any_clean = any_clean;
    }

    pthread_cond_broadcast(&queue->not_full);
    pthread_mutex_unlock(&queue->lock);

    return latest;
}

void queue_clear(work_queue *queue)
{
    pthread_mutex_lock(&queue->lock);

    while (queue->count > 0)
    {
        void *next_work = queue->buffer[queue->head];
        queue_free_item(queue, next_work);
        queue->head = (queue->head + 1) % QUEUE_SIZE;
        queue->count--;
    }

    pthread_cond_signal(&queue->not_full);
    pthread_mutex_unlock(&queue->lock);
}
