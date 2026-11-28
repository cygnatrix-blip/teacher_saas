import Redis from 'ioredis';
import { env } from '../config/env';

/** Minimal cache surface: Redis when REDIS_URL is set, in-memory fallback for local dev. */
export interface Cache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(...keys: string[]): Promise<void>;
  /** Increment a counter; the TTL is set when the key is created. */
  incr(key: string, ttlSeconds: number): Promise<{ count: number; ttl: number }>;
  close(): Promise<void>;
}

class RedisCache implements Cache {
  constructor(private r: Redis) {}
  get(k: string) {
    return this.r.get(k);
  }
  async set(k: string, v: string, ttl: number) {
    await this.r.set(k, v, 'EX', ttl);
  }
  async del(...keys: string[]) {
    if (keys.length) await this.r.del(...keys);
  }
  async incr(k: string, ttl: number) {
    const res = await this.r.multi().incr(k).expire(k, ttl, 'NX').ttl(k).exec();
    return { count: Number(res?.[0]?.[1] ?? 0), ttl: Number(res?.[2]?.[1] ?? ttl) };
  }
  async close() {
    await this.r.quit();
  }
}

class MemoryCache implements Cache {
  private m = new Map<string, { v: string; exp: number }>();
  private live(k: string) {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.exp <= Date.now()) {
      this.m.delete(k);
      return undefined;
    }
    return e;
  }
  async get(k: string) {
    return this.live(k)?.v ?? null;
  }
  async set(k: string, v: string, ttl: number) {
    this.m.set(k, { v, exp: Date.now() + ttl * 1000 });
  }
  async del(...keys: string[]) {
    keys.forEach((k) => this.m.delete(k));
  }
  async incr(k: string, ttl: number) {
    const e = this.live(k);
    if (!e) {
      this.m.set(k, { v: '1', exp: Date.now() + ttl * 1000 });
      return { count: 1, ttl };
    }
    e.v = String(Number(e.v) + 1);
    return { count: Number(e.v), ttl: Math.ceil((e.exp - Date.now()) / 1000) };
  }
  async close() {}
}

export const cache: Cache = env.REDIS_URL
  ? new RedisCache(new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 }))
  : new MemoryCache();

/** Fixed-window rate limiter. */
export async function hitLimit(key: string, max: number, windowSec: number) {
  const { count, ttl } = await cache.incr(`rl:${key}`, windowSec);
  return { allowed: count <= max, retryAfter: Math.max(ttl, 1) };
}
