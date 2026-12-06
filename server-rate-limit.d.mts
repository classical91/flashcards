// Types for the server's rate limiter. The runtime code lives in
// server-rate-limit.mjs and is plain JS — server.mjs runs untranspiled.

export type RateLimitVerdict = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

export type RateLimiter = {
  readonly limit: number;
  readonly windowMs: number;
  readonly size: number;
  peek: (key: string) => RateLimitVerdict;
  hit: (key: string) => RateLimitVerdict;
  reset: (key: string) => void;
  prune: () => void;
};

export declare const createRateLimiter: (options: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
  now?: () => number;
}) => RateLimiter;

export declare const readLimit: (
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
) => number;

export declare const clientAddress: (
  request: {
    headers: Record<string, string | string[] | undefined>;
    socket?: { remoteAddress?: string };
  },
  trustProxy: boolean,
) => string;
