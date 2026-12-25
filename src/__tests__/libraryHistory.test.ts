import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countSnapshot, dropsManyCards, shouldArchive } from "../../server-library-history.mjs";
import {
  type ApiServer,
  freshLibraryId,
  putLibrary,
  sampleSnapshot,
  startApiServer,
} from "./helpers/apiServer";

const withCards = (count: number) => ({
  librarySections: [
    {
      id: "s",
      decks: [
        { id: "d", cards: Array.from({ length: count }, (_, index) => ({ id: `c${index}` })) },
      ],
    },
  ],
});

describe("library history policy (FC-005)", () => {
  const minute = 60 * 1000;

  it("counts sections, decks and cards of any shape", () => {
    expect(countSnapshot(withCards(3))).toEqual({ sections: 1, decks: 1, cards: 3 });
    expect(countSnapshot(null)).toEqual({ sections: 0, decks: 0, cards: 0 });
  });

  it("keeps the first version, then at most one per interval", () => {
    const base = {
      outgoing: withCards(5),
      incoming: withCards(5),
      now: 100 * minute,
      intervalMs: 10 * minute,
    };
    expect(shouldArchive({ ...base, lastArchivedAt: null })).toBe(true);
    expect(shouldArchive({ ...base, lastArchivedAt: 95 * minute })).toBe(false);
    expect(shouldArchive({ ...base, lastArchivedAt: 90 * minute })).toBe(true);
  });

  it("always keeps the version a large deletion replaces", () => {
    expect(dropsManyCards(withCards(100), withCards(0))).toBe(true);
    expect(dropsManyCards(withCards(100), withCards(85))).toBe(false); // under 20%
    expect(dropsManyCards(withCards(20), withCards(12))).toBe(false); // under 10 cards
    expect(
      shouldArchive({
        outgoing: withCards(100),
        incoming: withCards(0),
        lastArchivedAt: 99 * 60 * 1000,
        now: 100 * 60 * 1000,
        intervalMs: 10 * 60 * 1000,
      }),
    ).toBe(true);
  });
});

// Ports are hardcoded per test file and vitest runs files in parallel; see the
// other server tests for the ports already taken (4599-4624).
describe("GET /api/libraries/:id/history (FC-005)", () => {
  let server: ApiServer;
  let throttled: ApiServer;

  beforeAll(async () => {
    [server, throttled] = await Promise.all([
      // Interval 0: every save keeps the version it replaces.
      startApiServer(4625, { LIBRARY_HISTORY_INTERVAL_MINUTES: "0", LIBRARY_HISTORY_LIMIT: "3" }),
      startApiServer(4626),
    ]);
  });
  afterAll(() => {
    server?.stop();
    throttled?.stop();
  });

  type Listing = { versions: { revision: number; cardCount: number; updatedAt: string }[] };
  const listHistory = async (base: ApiServer, libraryId: string) =>
    (await (await fetch(`${base.baseUrl}/api/libraries/${libraryId}/history`)).json()) as Listing;

  const saveRevisions = async (base: ApiServer, libraryId: string, terms: string[]) => {
    for (const [index, term] of terms.entries()) {
      const response = await putLibrary(base.baseUrl, libraryId, sampleSnapshot(term), {
        "If-Match": String(index),
      });
      expect(response.status).toBe(200);
    }
  };

  it("lists earlier versions newest first, and serves each one", async () => {
    const libraryId = freshLibraryId();
    await saveRevisions(server, libraryId, ["one", "two", "three"]);

    const { versions } = await listHistory(server, libraryId);
    expect(versions.map((version) => version.revision)).toEqual([2, 1]);
    expect(versions[0].cardCount).toBe(1);

    const response = await fetch(`${server.baseUrl}/api/libraries/${libraryId}/history/1`);
    const version = (await response.json()) as {
      revision: number;
      snapshot: { librarySections: { decks: { cards: { term: string }[] }[] }[] };
    };
    expect(version.revision).toBe(1);
    expect(version.snapshot.librarySections[0].decks[0].cards[0].term).toBe("one");
  });

  it("keeps only the newest LIBRARY_HISTORY_LIMIT versions", async () => {
    const libraryId = freshLibraryId();
    await saveRevisions(server, libraryId, ["a", "b", "c", "d", "e", "f"]);

    const { versions } = await listHistory(server, libraryId);
    expect(versions.map((version) => version.revision)).toEqual([5, 4, 3]);
    expect((await fetch(`${server.baseUrl}/api/libraries/${libraryId}/history/1`)).status).toBe(
      404,
    );
  });

  it("does not copy every auto-save under the default interval", async () => {
    const libraryId = freshLibraryId();
    await saveRevisions(throttled, libraryId, ["a", "b", "c", "d"]);

    // Only the first version replaced is kept; the rest are minutes apart.
    const { versions } = await listHistory(throttled, libraryId);
    expect(versions.map((version) => version.revision)).toEqual([1]);
  });

  it("is empty for a library with no history, and read-only", async () => {
    const libraryId = freshLibraryId();
    expect((await listHistory(server, libraryId)).versions).toEqual([]);

    const write = await fetch(`${server.baseUrl}/api/libraries/${libraryId}/history`, {
      method: "PUT",
    });
    expect(write.status).toBe(405);
  });
});
