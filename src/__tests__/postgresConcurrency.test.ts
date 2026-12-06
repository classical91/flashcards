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
