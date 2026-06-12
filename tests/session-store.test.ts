import { describe, it, expect, beforeEach, vi } from "vitest";
import { MemorySessionStore, RedisSessionStore, type RedisLike } from "../src/session-store.js";

describe("MemorySessionStore", () => {
  let store: MemorySessionStore;

  beforeEach(() => {
    store = new MemorySessionStore();
  });

  it("returns undefined for missing keys", async () => {
    expect(await store.get("missing")).toBeUndefined();
  });

  it("stores and retrieves values", async () => {
    await store.set("a", { hello: "world" });
    expect(await store.get("a")).toEqual({ hello: "world" });
  });

  it("deletes values", async () => {
    await store.set("b", 42);
    await store.delete("b");
    expect(await store.get("b")).toBeUndefined();
  });

  it("respects TTL: returns value before expiry", async () => {
    await store.set("c", "alive", 60);
    expect(await store.get("c")).toBe("alive");
  });

  it("respects TTL: returns undefined after expiry", async () => {
    // Manually set with already-expired timestamp by patching Date.now
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValueOnce(now).mockReturnValueOnce(now + 2000);
    await store.set("d", "dead", 1);
    expect(await store.get("d")).toBeUndefined();
    vi.restoreAllMocks();
  });

  it("overwrites existing values", async () => {
    await store.set("e", "first");
    await store.set("e", "second");
    expect(await store.get("e")).toBe("second");
  });
});

describe("RedisSessionStore", () => {
  function makeRedisMock(): RedisLike & {
    store: Map<string, string>;
    expiry: Map<string, number>;
  } {
    const store = new Map<string, string>();
    const expiry = new Map<string, number>();

    return {
      store,
      expiry,
      async get(key: string) {
        const val = store.get(key);
        return val !== undefined ? val : null;
      },
      async set(key: string, value: string, ...rest: unknown[]) {
        store.set(key, value);
        const exIdx = (rest as string[]).indexOf("EX");
        if (exIdx !== -1) {
          const ttl = rest[exIdx + 1] as number;
          expiry.set(key, ttl);
        }
        // NX handling for mock
        const nxIdx = (rest as string[]).indexOf("NX");
        if (nxIdx !== -1) {
          if (store.has(key)) return null;
          store.set(key, value);
        }
        return "OK";
      },
      async del(key: string) {
        store.delete(key);
        return 1;
      },
      async expire(key: string, seconds: number) {
        expiry.set(key, seconds);
        return 1;
      },
    } as unknown as RedisLike & { store: Map<string, string>; expiry: Map<string, number> };
  }

  it("stores and retrieves JSON-serialized values", async () => {
    const redis = makeRedisMock();
    const sessionStore = new RedisSessionStore(redis);
    await sessionStore.set("s1", { user: "alice", role: "admin" });
    const val = await sessionStore.get("s1");
    expect(val).toEqual({ user: "alice", role: "admin" });
  });

  it("returns undefined for missing keys", async () => {
    const redis = makeRedisMock();
    const sessionStore = new RedisSessionStore(redis);
    expect(await sessionStore.get("missing")).toBeUndefined();
  });

  it("applies TTL when provided", async () => {
    const redis = makeRedisMock();
    const sessionStore = new RedisSessionStore(redis);
    await sessionStore.set("s2", "data", 120);
    expect(redis.expiry.get("mcp:session:s2")).toBe(120);
  });

  it("applies default TTL when configured", async () => {
    const redis = makeRedisMock();
    const sessionStore = new RedisSessionStore(redis, { defaultTtlSeconds: 3600 });
    await sessionStore.set("s3", "data");
    expect(redis.expiry.get("mcp:session:s3")).toBe(3600);
  });

  it("uses custom key prefix", async () => {
    const redis = makeRedisMock();
    const sessionStore = new RedisSessionStore(redis, { keyPrefix: "custom:" });
    await sessionStore.set("s4", "val");
    expect(redis.store.has("custom:s4")).toBe(true);
  });

  it("deletes keys", async () => {
    const redis = makeRedisMock();
    const sessionStore = new RedisSessionStore(redis);
    await sessionStore.set("s5", "val");
    await sessionStore.delete("s5");
    expect(await sessionStore.get("s5")).toBeUndefined();
  });
});
