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
