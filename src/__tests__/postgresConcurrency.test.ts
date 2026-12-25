// pg ships no types and the repo doesn't take @types/pg for test-only use
// (see dailyCardPostgres.test.ts); the few calls below are typed by hand.
// @ts-expect-error -- untyped module
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type ApiServer,
  freshLibraryId,
  putLibrary,
  sampleSnapshot,
  startApiServer,
} from "./helpers/apiServer";

// FC-008 needs a real PostgreSQL: the race is in how Postgres locks (or can't
// lock) a row that does not exist yet. Set TEST_DATABASE_URL to a disposable
// database to run it; CI has none, so it is skipped there.
const databaseUrl = process.env.TEST_DATABASE_URL;
const port = 4624;

describe.skipIf(!databaseUrl)("PostgreSQL library writes under concurrency", () => {
  let server: ApiServer;

  beforeAll(async () => {
    server = await startApiServer(port, {
      DATABASE_URL: databaseUrl ?? "",
      ALLOW_MEMORY_STORAGE: "",
      RATE_LIMIT_WRITES_PER_MINUTE: "0",
      RATE_LIMIT_LIBRARY_CREATES_PER_HOUR: "0",
    });
    const health = (await (await fetch(`${server.baseUrl}/api/health`)).json()) as {
      storage: string;
    };
    expect(health.storage).toBe("postgres");
  });
  afterAll(() => server?.stop());

  const revisionOf = async (libraryId: string) =>
    (
      (await (await fetch(`${server.baseUrl}/api/libraries/${libraryId}`)).json()) as {
        revision: number;
      }
    ).revision;

  it("lets exactly one of many simultaneous first saves create the library", async () => {
    const libraryId = freshLibraryId();
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        putLibrary(server.baseUrl, libraryId, sampleSnapshot(`device ${index}`), {
          "If-Match": "0",
        }),
      ),
    );

    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(9);
    expect(await revisionOf(libraryId)).toBe(1);
  });

  it("never loses a revision when unconditional first saves race", async () => {
    const libraryId = freshLibraryId();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => putLibrary(server.baseUrl, libraryId, sampleSnapshot())),
    );

    const accepted = responses.filter((response) => response.status === 200).length;
    expect(responses.every((response) => [200, 409].includes(response.status))).toBe(true);
    // Every accepted write moved the revision on by exactly one.
    expect(await revisionOf(libraryId)).toBe(accepted);
  });

  it("lets exactly one of many updates from the same revision through", async () => {
    const libraryId = freshLibraryId();
    expect(
      (await putLibrary(server.baseUrl, libraryId, sampleSnapshot(), { "If-Match": "0" })).status,
    ).toBe(200);

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        putLibrary(server.baseUrl, libraryId, sampleSnapshot(`edit ${index}`), {
          "If-Match": "1",
        }),
      ),
    );

    expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(await revisionOf(libraryId)).toBe(2);
  });
});

describe.skipIf(!databaseUrl)("PostgreSQL library history (FC-005)", () => {
  let server: ApiServer;
  const adminToken = "postgres-history-admin-token";

  beforeAll(async () => {
    server = await startApiServer(4627, {
      DATABASE_URL: databaseUrl ?? "",
      ALLOW_MEMORY_STORAGE: "",
      LIBRARY_HISTORY_INTERVAL_MINUTES: "0",
      LIBRARY_HISTORY_LIMIT: "3",
      ADMIN_TOKEN: adminToken,
    });
  });
  afterAll(() => server?.stop());

  const versionsOf = async (libraryId: string) =>
    (
      (await (await fetch(`${server.baseUrl}/api/libraries/${libraryId}/history`)).json()) as {
        versions: { revision: number; cardCount: number }[];
      }
    ).versions;

  it("keeps the newest versions and serves their content", async () => {
    const libraryId = freshLibraryId();
    for (let revision = 0; revision < 6; revision += 1) {
      const response = await putLibrary(
        server.baseUrl,
        libraryId,
        sampleSnapshot(`v${revision + 1}`),
        {
          "If-Match": String(revision),
        },
      );
      expect(response.status).toBe(200);
    }

    const versions = await versionsOf(libraryId);
    expect(versions.map((version) => version.revision)).toEqual([5, 4, 3]);
    expect(versions[0].cardCount).toBe(1);

    const version = (await (
      await fetch(`${server.baseUrl}/api/libraries/${libraryId}/history/3`)
    ).json()) as { snapshot: { librarySections: { decks: { cards: { term: string }[] }[] }[] } };
    expect(version.snapshot.librarySections[0].decks[0].cards[0].term).toBe("v3");
  });

  it("deletes a library's history along with the library", async () => {
    const libraryId = freshLibraryId();
    await putLibrary(server.baseUrl, libraryId, sampleSnapshot("a"), { "If-Match": "0" });
    await putLibrary(server.baseUrl, libraryId, sampleSnapshot("b"), { "If-Match": "1" });
    expect(await versionsOf(libraryId)).toHaveLength(1);

    const deleted = await fetch(`${server.baseUrl}/api/admin/libraries/${libraryId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}`, "X-Confirm-Library-Id": libraryId },
    });
    expect(deleted.status).toBe(200);
    expect(await versionsOf(libraryId)).toEqual([]);
  });
});

describe.skipIf(!databaseUrl)("PostgreSQL share links (FC-007)", () => {
  let server: ApiServer;
  let db: {
    query: (
      sql: string,
      params?: unknown[],
    ) => Promise<{ rowCount: number; rows: Record<string, unknown>[] }>;
    end: () => Promise<void>;
  };
  const adminToken = "postgres-share-admin-token";

  beforeAll(async () => {
    server = await startApiServer(4630, {
      DATABASE_URL: databaseUrl ?? "",
      ALLOW_MEMORY_STORAGE: "",
      ADMIN_TOKEN: adminToken,
    });
    db = new pg.Pool({ connectionString: databaseUrl });
  });
  afterAll(async () => {
    server?.stop();
    await db?.end();
  });

  const share = async () =>
    (await (
      await fetch(`${server.baseUrl}/api/shared-decks`, {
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
      })
    ).json()) as { shareId: string; manageToken: string };
  const read = (shareId: string) => fetch(`${server.baseUrl}/api/shared-decks/${shareId}`);

  it("stores only a hash of the manage token, and revokes with it", async () => {
    const { shareId, manageToken } = await share();
    const row = await db.query(`SELECT manage_token_hash FROM shared_decks WHERE share_id = $1`, [
      shareId,
    ]);
    expect(row.rows[0].manage_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.rows[0].manage_token_hash).not.toContain(manageToken);

    const revoked = await fetch(`${server.baseUrl}/api/shared-decks/${shareId}`, {
      method: "DELETE",
      headers: { "X-Share-Token": manageToken },
    });
    expect(revoked.status).toBe(200);
    expect(
      (await db.query(`SELECT 1 FROM shared_decks WHERE share_id = $1`, [shareId])).rowCount,
    ).toBe(0);
  });

  it("treats an expired link as gone", async () => {
    const { shareId } = await share();
    await db.query(
      `UPDATE shared_decks SET expires_at = NOW() - INTERVAL '1 minute' WHERE share_id = $1`,
      [shareId],
    );
    expect((await read(shareId)).status).toBe(404);
  });

  it("leaves links from before manage tokens to an admin", async () => {
    const shareId = `legacy${Date.now()}`;
    await db.query(`INSERT INTO shared_decks (share_id, data) VALUES ($1, $2::jsonb)`, [
      shareId,
      JSON.stringify({
        version: 1,
        sharedAt: new Date().toISOString(),
        deck: {
          id: "d",
          title: "Old",
          subtitle: "",
          cards: [{ id: "c", term: "t", definition: "d" }],
        },
        section: { id: "s", title: "Topic", description: "" },
      }),
    ]);
    expect((await read(shareId)).status).toBe(200);

    const byToken = await fetch(`${server.baseUrl}/api/shared-decks/${shareId}`, {
      method: "DELETE",
      headers: { "X-Share-Token": "anything" },
    });
    expect(byToken.status).toBe(403);

    const byAdmin = await fetch(`${server.baseUrl}/api/shared-decks/${shareId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(byAdmin.status).toBe(200);
  });
});
