import { describe, expect, it } from "vitest";
import { clientAddress, createRateLimiter, readLimit } from "../../server-rate-limit.mjs";

describe("createRateLimiter", () => {
  it("allows `limit` hits per window, then refuses until the window resets", () => {
    let time = 0;
    const limiter = createRateLimiter({ limit: 2, windowMs: 1000, now: () => time });

    expect(limiter.hit("a").allowed).toBe(true);
    expect(limiter.hit("a").allowed).toBe(true);
    const refused = limiter.hit("a");
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(1);

    // Other clients have their own budget.
    expect(limiter.hit("b").allowed).toBe(true);

    time = 1000;
    expect(limiter.hit("a").allowed).toBe(true);
  });

  it("peeks without counting and resets on demand", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => 0 });
    expect(limiter.peek("a").allowed).toBe(true);
    expect(limiter.peek("a").allowed).toBe(true);
    limiter.hit("a");
    expect(limiter.peek("a").allowed).toBe(false);
    limiter.reset("a");
    expect(limiter.peek("a").allowed).toBe(true);
  });

  it("does not grow without bound under a flood of clients", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, maxKeys: 10, now: () => 0 });
    for (let index = 0; index < 100; index += 1) limiter.hit(`client-${index}`);
    expect(limiter.size).toBeLessThanOrEqual(10);
  });
});

describe("readLimit", () => {
  it("parses non-negative integers and falls back otherwise", () => {
    expect(readLimit({ X: "7" }, "X", 3)).toBe(7);
    expect(readLimit({ X: "0" }, "X", 3)).toBe(0);
    expect(readLimit({ X: "-1" }, "X", 3)).toBe(3);
    expect(readLimit({ X: "lots" }, "X", 3)).toBe(3);
    expect(readLimit({}, "X", 3)).toBe(3);
  });
});

describe("clientAddress", () => {
  const request = (forwarded?: string) => ({
    headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded },
    socket: { remoteAddress: "10.0.0.1" },
  });

  it("uses the socket address unless the proxy is trusted", () => {
    expect(clientAddress(request("1.2.3.4"), false)).toBe("10.0.0.1");
  });

  it("uses the entry the nearest proxy appended, not one the client could forge", () => {
    expect(clientAddress(request("6.6.6.6, 1.2.3.4"), true)).toBe("1.2.3.4");
    expect(clientAddress(request(), true)).toBe("10.0.0.1");
  });
});
