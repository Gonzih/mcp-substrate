import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { withSingleton } from "../src/with-singleton.js";
import type { RedisLike } from "../src/session-store.js";

// Minimal in-process Redis mock that supports the NX/EX SET semantics
function makeRedisMock(): RedisLike & { store: Map<string, string> } {
  const store = new Map<string, string>();

  const mock: RedisLike & { store: Map<string, string> } = {
    store,
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async set(key: string, value: string, ...rest: unknown[]) {
      const flags = rest as string[];
      const hasNX = flags.includes("NX");
      const exIdx = flags.indexOf("EX");
      const ttl = exIdx !== -1 ? (flags[exIdx + 1] as unknown as number) : undefined;

      if (hasNX && store.has(key)) {
        return null;
      }
      store.set(key, value);
      void ttl; // TTL not enforced in mock — tests use direct inspection
      return "OK";
    },
    async del(key: string) {
      store.delete(key);
      return 1;
    },
    async expire(key: string, _seconds: number) {
      // Track that expire was called (store still alive)
      return store.has(key) ? 1 : 0;
    },
  } as unknown as RedisLike & { store: Map<string, string> };

  return mock;
}

describe("withSingleton", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("runs fn when the lock is available", async () => {
    const redis = makeRedisMock();
    let ran = false;
    await withSingleton(redis, "test:lock", async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it("skips fn when another instance holds the lock", async () => {
    const redis = makeRedisMock();
    // Pre-populate the lock so NX will fail
    redis.store.set("test:lock", "other-instance");

    let ran = false;
    await withSingleton(redis, "test:lock", async () => {
      ran = true;
    });
    expect(ran).toBe(false);
  });

  it("releases the lock after fn completes", async () => {
    const redis = makeRedisMock();
    await withSingleton(redis, "test:lock", async () => {
      /* noop */
    });
    expect(redis.store.has("test:lock")).toBe(false);
  });

  it("does not release lock if another instance stole it", async () => {
    const redis = makeRedisMock();
    const otherValue = "other-instance";

    await withSingleton(redis, "test:lock:steal", async () => {
      // Simulate Redis failover: another instance now owns the key
      redis.store.set("test:lock:steal", otherValue);
    });

    // Lock should still belong to the "other" instance, not be deleted
    expect(redis.store.get("test:lock:steal")).toBe(otherValue);
  });

  it("throws when refreshIntervalMs >= ttlSeconds * 1000", async () => {
    const redis = makeRedisMock();
    await expect(
      withSingleton(redis, "bad:config", async () => {}, {
        ttlSeconds: 10,
        refreshIntervalMs: 10_000,
      }),
    ).rejects.toThrow("refreshIntervalMs");
  });

  it("releases the lock even when fn throws", async () => {
    const redis = makeRedisMock();
    await expect(
      withSingleton(redis, "test:throw", async () => {
        throw new Error("worker crashed");
      }),
    ).rejects.toThrow("worker crashed");

    expect(redis.store.has("test:throw")).toBe(false);
  });

  it("leader election: second call acquires lock after first completes", async () => {
    const redis = makeRedisMock();
    const calls: number[] = [];

    await withSingleton(redis, "test:sequential", async () => {
      calls.push(1);
    });
    await withSingleton(redis, "test:sequential", async () => {
      calls.push(2);
    });

    expect(calls).toEqual([1, 2]);
  });
});
