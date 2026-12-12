/**
 * Small fixed-window rate limiter kept in memory (no extra dependency).
 * One instance tracks one kind of action, keyed by IP address or socket id.
 */
class RateLimiter {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.entries = new Map();
  }

  current(key, now) {
    const entry = this.entries.get(key);
    if (!entry || now - entry.start >= this.windowMs) return null;
    return entry;
  }

  /** Records one action. Returns false when the key is over its limit. */
  hit(key, now = Date.now()) {
    let entry = this.current(key, now);
    if (!entry) {
      entry = { start: now, count: 0 };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }

  /** True when the key has already used its whole allowance (without recording anything). */
  isLimited(key, now = Date.now()) {
    const entry = this.current(key, now);
    return Boolean(entry && entry.count >= this.limit);
  }

  delete(key) {
    this.entries.delete(key);
  }

  /** Drops expired windows so the map doesn't grow forever. */
  sweep(now = Date.now()) {
    for (const [key, entry] of this.entries) {
      if (now - entry.start >= this.windowMs) this.entries.delete(key);
    }
  }
}

module.exports = { RateLimiter };
