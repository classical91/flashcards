// Fixed-window rate limiting for the API, kept in process memory.
//
// One server process serves this app, so an in-memory counter is enough: it
// needs no extra infrastructure and resets harmlessly on restart. If the API
// is ever scaled to several replicas, each one counts on its own and the
// effective limit multiplies by the replica count.

/**
 * Creates a limiter that allows `limit` hits per `windowMs` for each key.
 *
 * `hit(key)` counts one attempt and says whether it is allowed. `peek(key)`
 * reports the same verdict without counting — used where only failures should
 * count (admin login), so the check happens before the attempt and the hit
 * after it fails. `reset(key)` clears a key (a successful login).
 */
export const createRateLimiter = ({ limit, windowMs, maxKeys = 50_000, now = Date.now }) => {
  const buckets = new Map();

  const current = (key) => {
    const time = now();
    const bucket = buckets.get(key);
    if (bucket && bucket.resetAt > time) return bucket;
    if (bucket) buckets.delete(key);
    return null;
  };

  const verdict = (bucket) => {
    const time = now();
    const count = bucket?.count ?? 0;
    const resetAt = bucket?.resetAt ?? time + windowMs;
    return {
      allowed: count < limit,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt - time) / 1000)),
    };
  };

  const prune = () => {
    const time = now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= time) buckets.delete(key);
    }
    // Still full of live keys (a flood from many addresses): drop the oldest
    // rather than grow without bound. Map iteration is insertion order.
    while (buckets.size >= maxKeys) {
      buckets.delete(buckets.keys().next().value);
    }
  };

  return {
    limit,
    windowMs,
    peek: (key) => verdict(current(key)),
    hit: (key) => {
      let bucket = current(key);
      if (!bucket) {
        if (buckets.size >= maxKeys) prune();
        bucket = { count: 0, resetAt: now() + windowMs };
        buckets.set(key, bucket);
      }
      if (bucket.count >= limit) return verdict(bucket);
      bucket.count += 1;
      // Report as it stood when the hit was admitted.
      return { ...verdict(bucket), allowed: true };
    },
    reset: (key) => {
      buckets.delete(key);
    },
    prune,
    get size() {
      return buckets.size;
    },
  };
};

/**
 * Reads a positive integer limit from the environment, falling back to
 * `fallback` when it is unset or malformed. `0` disables that limit.
 */
export const readLimit = (env, name, fallback) => {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const firstHeader = (value) => (Array.isArray(value) ? value[0] : value);

/**
 * The address a request should be counted against.
 *
 * Behind a reverse proxy (Railway) every request arrives from the proxy, so
 * the socket address would put the whole world in one bucket. When
 * `trustProxy` is on, the client is the LAST X-Forwarded-For entry — the one
 * the nearest proxy appended. Earlier entries are whatever the client sent and
 * could be forged to dodge the limit.
 */
export const clientAddress = (request, trustProxy) => {
  if (trustProxy) {
    const forwarded = firstHeader(request.headers["x-forwarded-for"]);
    if (typeof forwarded === "string" && forwarded.trim()) {
      const parts = forwarded
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (parts.length) return parts[parts.length - 1];
    }
  }
  return request.socket?.remoteAddress ?? "unknown";
};
