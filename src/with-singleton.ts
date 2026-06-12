import type { RedisLike } from "./session-store.js";

/**
 * Options for the `withSingleton` leader-election loop.
 */
export interface WithSingletonOptions {
  /**
   * How often (ms) the leader refreshes its lock before TTL expires.
   * Default: 15 000 ms.
   */
  refreshIntervalMs?: number;
  /**
   * Redis key TTL in seconds. Must be > refreshIntervalMs/1000.
   * Default: 30 s.
   */
  ttlSeconds?: number;
}

/**
 * withSingleton — run a background worker in exactly one process across N replicas.
 *
 * The problem: when you deploy an MCP server with `replicas: 3`, any background poller
 * (queue drain, scheduled job, rate-limit flusher) runs three times — or you need a
 * separate singleton pod just to host it.
 *
 * withSingleton uses a Redis `SET NX EX` leader lock so that only the first instance
 * that acquires the lock runs `fn`. If the leader dies, the lock expires after `ttlSeconds`
 * and another instance becomes the leader.
 *
 * The lock is refreshed every `refreshIntervalMs` to prevent false leader eviction under load.
 *
 * @param redis   An ioredis (or compatible) client.
 * @param key     Unique lock key identifying this singleton (e.g. `'my-app:queue-poller'`).
 * @param fn      Async worker function. Run only in the leader process. Typically sets up
 *                timers or event loops — it should not return until the process shuts down.
 * @param options Optional tuning parameters.
 *
 * @example
 * ```ts
 * await withSingleton(redis, 'my-app:queue-poller', async () => {
 *   setInterval(() => pollQueue(), 3_000);
 * });
 * ```
 */
export async function withSingleton(
  redis: RedisLike,
  key: string,
  fn: () => void | Promise<void>,
  options?: WithSingletonOptions,
): Promise<void> {
  const ttlSeconds = options?.ttlSeconds ?? 30;
  const refreshIntervalMs = options?.refreshIntervalMs ?? 15_000;

  if (refreshIntervalMs / 1000 >= ttlSeconds) {
    throw new Error(
      `refreshIntervalMs (${refreshIntervalMs}ms) must be less than ttlSeconds (${ttlSeconds}s) * 1000`,
    );
  }

  const instanceId = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const acquired = await redis.set(key, instanceId, "EX", ttlSeconds, "NX");

  if (acquired === null) {
    // Another instance holds the lock — skip silently
    return;
  }

  // We are the leader. Start the refresh heartbeat before calling fn().
  const refreshTimer = setInterval(async () => {
    try {
      // Only extend TTL if we still own the lock
      const current = await redis.get(key);
      if (current === instanceId) {
        await redis.expire(key, ttlSeconds);
      } else {
        // Lost leadership (e.g., Redis failover extended an old key) — stop refreshing
        clearInterval(refreshTimer);
      }
    } catch {
      // Transient Redis error — keep trying next cycle
    }
  }, refreshIntervalMs);

  // Unref so the timer doesn't prevent process exit
  if (typeof refreshTimer === "object" && refreshTimer !== null && "unref" in refreshTimer) {
    (refreshTimer as NodeJS.Timeout).unref();
  }

  try {
    await fn();
  } finally {
    clearInterval(refreshTimer);
    // Best-effort lock release on clean shutdown
    try {
      const current = await redis.get(key);
      if (current === instanceId) {
        await redis.del(key);
      }
    } catch {
      // Ignore cleanup errors — TTL will expire naturally
    }
  }
}
