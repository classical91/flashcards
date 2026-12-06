import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ApiServer,
  freshLibraryId,
  putLibrary,
  sampleSnapshot,
  startApiServer,
} from "./helpers/apiServer";

// Ports are hardcoded per test file and vitest runs files in parallel; see the
// other server tests for the ports already taken (4599-4611).
const productionPort = 4620;
const limitedPort = 4621;
const strictPort = 4622;
const defaultPort = 4623;

describe("production without DATABASE_URL (FC-003)", () => {
  let server: ApiServer;

  beforeAll(async () => {
    server = await startApiServer(
      productionPort,
      { NODE_ENV: "production", ALLOW_MEMORY_STORAGE: "" },
      { expectHealthy: false },
    );
  });
  afterAll(() => server?.stop());

  it("reports unhealthy storage instead of falling back to memory", async () => {
    const response = await fetch(`${server.baseUrl}/api/health`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, storage: "unavailable" });
  });

  it("refuses cloud saves that would be lost on restart", async () => {
    const response = await putLibrary(server.baseUrl, freshLibraryId(), sampleSnapshot(), {
      "If-Match": "0",
    });
    expect(response.status).toBe(503);
  });
});

describe("rate limits (FC-002)", () => {
  let server: ApiServer;
  const adminToken = "correct-horse-battery-staple";

  beforeAll(async () => {
    server = await startApiServer(limitedPort, {
      ADMIN_TOKEN: adminToken,
      RATE_LIMIT_ADMIN_LOGIN_FAILURES: "2",
      RATE_LIMIT_SHARE_CREATES_PER_HOUR: "2",
      RATE_LIMIT_LIBRARY_CREATES_PER_HOUR: "2",
      RATE_LIMIT_WRITES_PER_MINUTE: "8",
      RATE_LIMIT_READS_PER_MINUTE: "5",
    });
  });
  afterAll(() => server?.stop());

  const login = (password: string) =>
    fetch(`${server.baseUrl}/api/admin/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.baseUrl },
      body: JSON.stringify({ username: "admin", password }),
    });

  it("throttles admin sign-in after repeated failures, even with the right password", async () => {
    expect((await login("wrong-1")).status).toBe(401);
    expect((await login("wrong-2")).status).toBe(401);

    const blocked = await login(adminToken);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(((await blocked.json()) as { error: string }).error).toBe("rate_limited");
  });

  it("caps share link creation per client", async () => {
    const share = () =>
      fetch(`${server.baseUrl}/api/shared-decks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deck: {
            id: "d",
            title: "Deck",
            subtitle: "",
            cards: [{ id: "c", term: "t", definition: "d" }],
          },
          section: { id: "s", title: "Topic", description: "" },
        }),
      });

    expect((await share()).status).toBe(200);
    expect((await share()).status).toBe(200);
    expect((await share()).status).toBe(429);
  });

  it("caps new libraries per client but keeps saving existing ones", async () => {
    const first = freshLibraryId();
    expect(
      (await putLibrary(server.baseUrl, first, sampleSnapshot(), { "If-Match": "0" })).status,
    ).toBe(200);
    expect(
      (await putLibrary(server.baseUrl, freshLibraryId(), sampleSnapshot(), { "If-Match": "0" }))
        .status,
    ).toBe(200);

    const third = await putLibrary(server.baseUrl, freshLibraryId(), sampleSnapshot(), {
      "If-Match": "0",
    });
    expect(third.status).toBe(429);

    // Updating a library that already exists is not a creation.
    const update = await putLibrary(server.baseUrl, first, sampleSnapshot("edited"), {
      "If-Match": "1",
    });
    expect(update.status).toBe(200);
  });

  it("caps saves per minute", async () => {
    // Earlier tests in this block used 4 of the 8 writes.
    const libraryId = freshLibraryId();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push((await putLibrary(server.baseUrl, libraryId, sampleSnapshot())).status);
    }
    expect(statuses).toContain(429);
  });

  it("caps reads per minute without touching the health check", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 7; attempt += 1) {
      statuses.push((await fetch(`${server.baseUrl}/api/libraries/${freshLibraryId()}`)).status);
    }
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses.slice(5)).toEqual([429, 429]);
    expect((await fetch(`${server.baseUrl}/api/health`)).status).toBe(200);
  });
});

describe("revision handling (FC-004, FC-008)", () => {
  let server: ApiServer;
  let strict: ApiServer;

  beforeAll(async () => {
    [server, strict] = await Promise.all([
      startApiServer(defaultPort),
      startApiServer(strictPort, { REQUIRE_LIBRARY_REVISION: "true" }),
    ]);
  });
  afterAll(() => {
    server?.stop();
    strict?.stop();
  });

  it("returns the winner when two devices both create the same library", async () => {
    const libraryId = freshLibraryId();
    const [a, b] = await Promise.all([
      putLibrary(server.baseUrl, libraryId, sampleSnapshot("from A"), { "If-Match": "0" }),
      putLibrary(server.baseUrl, libraryId, sampleSnapshot("from B"), { "If-Match": "0" }),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    const payload = (await loser.json()) as { current: { revision: number } };
    expect(payload.current.revision).toBe(1);
  });

  it("treats If-Match on a library that does not exist as a conflict, not a create", async () => {
    const response = await putLibrary(server.baseUrl, freshLibraryId(), sampleSnapshot(), {
      "If-Match": "3",
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { current: unknown }).current).toBeNull();
  });

  it("still accepts unconditional writes by default, for existing integrations", async () => {
    const response = await putLibrary(server.baseUrl, freshLibraryId(), sampleSnapshot());
    expect(response.status).toBe(200);
  });

  it("can be told to require If-Match", async () => {
    const libraryId = freshLibraryId();
    const blind = await putLibrary(strict.baseUrl, libraryId, sampleSnapshot());
    expect(blind.status).toBe(428);

    const conditional = await putLibrary(strict.baseUrl, libraryId, sampleSnapshot(), {
      "If-Match": "0",
    });
    expect(conditional.status).toBe(200);
  });
});
