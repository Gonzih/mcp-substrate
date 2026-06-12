/**
 * SessionStore — portable key/value abstraction for per-session state across pods.
 *
 * The SDK has no built-in persistence layer: when a Kubernetes pod restarts, every
 * in-memory session is lost. These types define a contract for injecting any
 * backend (Redis, DynamoDB, in-memory for tests) without changing your server code.
 */

/**
 * Minimal async key/value interface for session state.
 * Implement this to swap backends without touching server logic.
 */
export interface SessionStore {
  /**
   * Retrieve a value by session ID. Returns `undefined` if the key does not exist.
   */
  get(id: string): Promise<unknown>;

  /**
   * Persist a value. An optional TTL (seconds) evicts the entry automatically.
   */
  set(id: string, value: unknown, ttlSeconds?: number): Promise<void>;

  /**
   * Remove a session entry immediately (e.g. on client disconnect).
   */
  delete(id: string): Promise<void>;
}

/**
 * In-memory SessionStore implementation for local dev and unit tests.
 * NOT suitable for multi-pod deployments — use RedisSessionStore in production.
 */
export class MemorySessionStore implements SessionStore {
  private readonly store = new Map<string, { value: unknown; expiresAt: number | undefined }>();

  async get(id: string): Promise<unknown> {
    const entry = this.store.get(id);
    if (!entry) return undefined;
    if (entry.expiresAt !== undefined && Date.now() > entry.expiresAt) {
      this.store.delete(id);
      return undefined;
    }
    return entry.value;
  }

  async set(id: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const expiresAt: number | undefined =
      ttlSeconds !== undefined ? Date.now() + ttlSeconds * 1000 : undefined;
    this.store.set(id, { value, expiresAt });
  }

  async delete(id: string): Promise<void> {
    this.store.delete(id);
  }
}

/**
 * Redis-backed SessionStore for production multi-pod deployments.
 *
 * Requires `ioredis` to be installed (`npm install ioredis`).
 * Session data is serialized as JSON — values must be JSON-serializable.
 *
 * @example
 * ```ts
 * import Redis from 'ioredis';
 * const redis = new Redis(process.env.REDIS_URL);
 * const store = new RedisSessionStore(redis, { keyPrefix: 'mcp:session:', defaultTtlSeconds: 3600 });
 * ```
 */
export class RedisSessionStore implements SessionStore {
  private readonly keyPrefix: string;
  private readonly defaultTtl: number | undefined;

  constructor(
    private readonly redis: RedisLike,
    options?: { keyPrefix?: string; defaultTtlSeconds?: number },
  ) {
    this.keyPrefix = options?.keyPrefix ?? "mcp:session:";
    this.defaultTtl = options?.defaultTtlSeconds;
  }

  private key(id: string): string {
    return `${this.keyPrefix}${id}`;
  }

  async get(id: string): Promise<unknown> {
    const raw = await this.redis.get(this.key(id));
    if (raw === null) return undefined;
    return JSON.parse(raw) as unknown;
  }

  async set(id: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const ttl = ttlSeconds ?? this.defaultTtl;
    const serialized = JSON.stringify(value);
    if (ttl !== undefined) {
      await this.redis.set(this.key(id), serialized, "EX", ttl);
    } else {
      await this.redis.set(this.key(id), serialized);
    }
  }

  async delete(id: string): Promise<void> {
    await this.redis.del(this.key(id));
  }
}

/**
 * Minimal interface satisfied by both `ioredis` and `ioredis-mock`.
 * Using a structural type keeps the optional `ioredis` peer dep from being a compile-time hard dep.
 */
export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  set(key: string, value: string, exFlag: "EX", seconds: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
  set(key: string, value: string, nxFlag: "NX"): Promise<string | null>;
  set(
    key: string,
    value: string,
    exFlag: "EX",
    seconds: number,
    nxFlag: "NX",
  ): Promise<string | null>;
  expire(key: string, seconds: number): Promise<unknown>;
}
