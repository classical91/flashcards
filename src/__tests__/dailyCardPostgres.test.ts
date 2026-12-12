// The canonical Card of the Day against a real PostgreSQL.
//
// dailyCardApi.test.ts covers the route against the in-memory store. These run
// the same server on Postgres and drive the races that only a real database
// can produce: they hold row locks from a separate connection so a request
// stops at an exact point in resolveCanonicalDailyCard, change the library
// underneath it, and then let it go.
//
// They need a database to write throwaway rows into, so they run only when
// DAILY_CARD_TEST_DATABASE_URL is set, e.g.
//
//   DAILY_CARD_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npx vitest run dailyCardPostgres
//
// Every library they create has a per-run id and is deleted afterwards.
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
// pg ships no types of its own, and @types/pg is not worth a dependency for
// the handful of calls below; they are typed by hand instead.
// @ts-expect-error -- untyped module
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pickDailyCard, toDateKey } from "../lib/dailyCard";

const databaseUrl = process.env.DAILY_CARD_TEST_DATABASE_URL ?? "";
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const port = 4611;
const baseUrl = `http://127.0.0.1:${port}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const today = toDateKey(new Date());

type DailyCardResponse = {
  exists?: boolean;
  dateKey?: string;
  card?: { id: string } | null;
  deck?: { id: string };
};

const cardsFor = (deckId: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${deckId}-card-${index}`,
    term: `${deckId} term ${index}`,
    definition: `${deckId} definition ${index}`,
  }));

const sectionsFor = (without: string[] = []) => [
  {
    id: "section-gpt",
    title: "GPT",
    description: "",
    decks: [
      { id: "deck-a", title: "Deck A", subtitle: "", cards: cardsFor("deck-a", 5) },
      { id: "deck-b", title: "Deck B", subtitle: "", cards: cardsFor("deck-b", 4) },
    ].map((deck) => ({ ...deck, cards: deck.cards.filter((card) => !without.includes(card.id)) })),
  },
];

const allCardIds = (sections: ReturnType<typeof sectionsFor>) =>
  sections.flatMap((section) => section.decks.flatMap((deck) => deck.cards.map((card) => card.id)));

const snapshotFor = (without: string[] = [], known: Record<string, string[]> = {}) => ({
  version: 1,
  exportedAt: new Date().toISOString(),
  librarySections: sectionsFor(without),
  deckProgress: Object.fromEntries(
    Object.entries(known).map(([deckId, knownIds]) => [
      deckId,
      { currentCardId: knownIds[0] ?? "", knownIds, isFlipped: false, studyMode: "all" },
    ]),
  ),
  selectedDeckId: "deck-a",
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves with the promise's value, or "pending" if it is still waiting after `ms`. */
const settledWithin = async <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, sleep(ms).then(() => "pending" as const)]);

const getDailyCard = async (id: string) => {
  const response = await fetch(`${baseUrl}/api/libraries/${id}/daily-card?date=${today}`);
  return { status: response.status, payload: (await response.json()) as DailyCardResponse };
};

const putLibrary = async (id: string, snapshot: ReturnType<typeof snapshotFor>) => {
  const response = await fetch(`${baseUrl}/api/libraries/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(snapshot),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { revision: number };
};

const getLibrary = async (id: string) =>
  (await (await fetch(`${baseUrl}/api/libraries/${id}`)).json()) as {
    revision: number;
    snapshot: unknown;
  };

type QueryResult = { rows: Record<string, unknown>[]; rowCount: number | null };
type Query = (sql: string, params?: unknown[]) => Promise<QueryResult>;
type PoolClient = { query: Query; release: () => void };
type Pool = { query: Query; connect: () => Promise<PoolClient>; end: () => Promise<void> };

let serverProcess: ChildProcess;
let db: Pool;
let nextId = 0;
const created: string[] = [];

const freshLibraryId = () => {
  nextId += 1;
  const id = `pg-daily-${runId}-${nextId}`;
  created.push(id);
  return id;
};

/** Waits until some other backend is blocked on a lock while running `queryFragment`. */
const waitForBlocked = async (queryFragment: string) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const { rowCount } = await db.query(
      `SELECT 1 FROM pg_stat_activity
       WHERE wait_event_type = 'Lock' AND query LIKE $1 AND pid <> pg_backend_pid()`,
      [`%${queryFragment}%`],
    );
    if (rowCount) return true;
    await sleep(20);
  }
  return false;
};

const waitForServer = async () => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok && (await response.json()).storage === "postgres") return;
    } catch {
      // Server not listening yet.
    }
    await sleep(100);
  }
  throw new Error("Server did not come up on Postgres in time.");
};

describe.skipIf(!databaseUrl)("the canonical Card of the Day on PostgreSQL", () => {
  beforeAll(async () => {
    db = new pg.Pool({ connectionString: databaseUrl, max: 4 }) as Pool;
    serverProcess = spawn("node", ["server.mjs"], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        ALLOW_CUSTOM_LIBRARY_IDS: "true",
        ALLOW_MEMORY_STORAGE: "false",
        DATABASE_URL: databaseUrl,
        NODE_ENV: "test",
        // These tests hammer one library on purpose; the per-key limits would
        // otherwise turn their requests into 429s.
        RATE_LIMIT_READS_PER_MINUTE: "0",
        RATE_LIMIT_WRITES_PER_MINUTE: "0",
        RATE_LIMIT_LIBRARY_CREATES_PER_HOUR: "0",
      },
      stdio: "ignore",
    });
    await waitForServer();
  }, 30000);

  afterAll(async () => {
    serverProcess?.kill();
    if (db) {
      await db.query(`DELETE FROM daily_card_selections WHERE library_id = ANY($1)`, [created]);
      await db.query(`DELETE FROM library_snapshots WHERE library_id = ANY($1)`, [created]);
      await db.end();
    }
  });

  it("settles simultaneous first requests on one stored card", async () => {
    const id = freshLibraryId();
    await putLibrary(id, snapshotFor());
    const answers = await Promise.all(Array.from({ length: 16 }, () => getDailyCard(id)));
    expect(answers.every((answer) => answer.status === 200)).toBe(true);
    expect(new Set(answers.map((answer) => answer.payload.card?.id)).size).toBe(1);

    const { rows } = await db.query(
      `SELECT card_id FROM daily_card_selections WHERE library_id = $1 AND date_key = $2`,
      [id, today],
    );
    expect(rows).toEqual([{ card_id: answers[0].payload.card?.id }]);
  });

  it("returns one card to every request made while progress is being saved", async () => {
    const id = freshLibraryId();
    await putLibrary(id, snapshotFor());
    const picked = (await getDailyCard(id)).payload.card!.id;
    const deck = picked.split("-card-")[0];

    const [answers] = await Promise.all([
      Promise.all(Array.from({ length: 12 }, () => getDailyCard(id))),
      // The day's card and others marked known, mid-flight.
      putLibrary(id, snapshotFor([], { [deck]: [picked], "deck-b": ["deck-b-card-0"] })),
      putLibrary(id, snapshotFor([], { [deck]: [picked] })),
    ]);
    expect(new Set(answers.map((answer) => answer.payload.card?.id))).toEqual(new Set([picked]));
    expect((await getDailyCard(id)).payload.card?.id).toBe(picked);
  });

  it("replaces a deleted card once, with one that exists, and keeps it", async () => {
    const id = freshLibraryId();
    await putLibrary(id, snapshotFor());
    const picked = (await getDailyCard(id)).payload.card!.id;
    await putLibrary(id, snapshotFor([picked]));

    const answers = await Promise.all(Array.from({ length: 8 }, () => getDailyCard(id)));
    const replacement = answers[0].payload.card?.id;
    expect(replacement).not.toBe(picked);
    expect(allCardIds(sectionsFor([picked]))).toContain(replacement);
    expect(new Set(answers.map((answer) => answer.payload.card?.id))).toEqual(
      new Set([replacement]),
    );
    // It was the rule's own replacement, not something else.
    expect(replacement).toBe(pickDailyCard(sectionsFor([picked]), {}, today)?.cardId);
  });

  it("never changes the library's revision or progress", async () => {
    const id = freshLibraryId();
    await putLibrary(id, snapshotFor([], { "deck-a": ["deck-a-card-0"] }));
    const before = await getLibrary(id);
    await Promise.all(Array.from({ length: 6 }, () => getDailyCard(id)));
    const after = await getLibrary(id);
    expect(after.revision).toBe(before.revision);
    expect(after.snapshot).toEqual(before.snapshot);
  });

  // The suspected race, reproduced. A request reads the library while the
  // day's card is deleted and decides to replace it; before its replacement
  // lands, the card is restored and another device is served it. Without a
  // revision check the late replacement still wins, and the two devices end
  // the day on different cards.
  it("does not let a replacement decided on an old revision move the card from under another device", async () => {
    const id = freshLibraryId();
    await putLibrary(id, snapshotFor());
    const picked = (await getDailyCard(id)).payload.card!.id;
    // Deleted on one device. Nobody asks for the card in between, so the
    // stored pick still names it.
    await putLibrary(id, snapshotFor([picked]));

    const lock = await db.connect();
    try {
      await lock.query("BEGIN");
      await lock.query(
        `SELECT 1 FROM daily_card_selections WHERE library_id = $1 AND date_key = $2 FOR UPDATE`,
        [id, today],
      );

      // Request X reads the deleted-card revision and stops at its replacement.
      const x = getDailyCard(id);
      expect(await waitForBlocked("UPDATE daily_card_selections")).toBe(true);

      // The card is restored, and device Y asks.
      const restore = putLibrary(id, snapshotFor());
      await settledWithin(restore, 400);
      const y = getDailyCard(id);
      await settledWithin(y, 400);

      await lock.query("COMMIT");
      const [xAnswer, yAnswer] = await Promise.all([x, y, restore]);
      const final = await getDailyCard(id);

      expect(xAnswer.status).toBe(200);
      expect(yAnswer.status).toBe(200);
      expect(yAnswer.payload.card?.id).toBe(xAnswer.payload.card?.id);
      expect(final.payload.card?.id).toBe(xAnswer.payload.card?.id);
      expect(allCardIds(sectionsFor())).toContain(final.payload.card?.id);
    } finally {
      await lock.query("ROLLBACK").catch(() => {});
      lock.release();
    }
  });

  // The same race from the other side: the restore is already being saved
  // (its transaction holds the library row) when a request that read the old
  // revision tries to replace the card. The restore commits first, so the
  // stored card is valid in the newest revision and must stay.
  it("does not let a stale snapshot overwrite a card the newest revision still has", async () => {
    const id = freshLibraryId();
    await putLibrary(id, snapshotFor());
    const picked = (await getDailyCard(id)).payload.card!.id;
    await putLibrary(id, snapshotFor([picked]));

    const save = await db.connect();
    try {
      // A save in progress, exactly as saveLibrarySnapshot holds it.
      await save.query("BEGIN");
      const { rows } = await save.query(
        `SELECT revision FROM library_snapshots WHERE library_id = $1 FOR UPDATE`,
        [id],
      );

      const x = getDailyCard(id);
      await settledWithin(x, 500);

      await save.query(
        `UPDATE library_snapshots SET data = $2::jsonb, revision = $3, updated_at = NOW()
         WHERE library_id = $1`,
        [id, JSON.stringify(snapshotFor()), Number(rows[0].revision) + 1],
      );
      await save.query("COMMIT");

      const xAnswer = await x;
      expect(xAnswer.status).toBe(200);
      expect(xAnswer.payload.card?.id).toBe(picked);
      expect((await getDailyCard(id)).payload.card?.id).toBe(picked);
    } finally {
      await save.query("ROLLBACK").catch(() => {});
      save.release();
    }
  });

  it("does not replace a card again when a deletion and its restoration race reads", async () => {
    const id = freshLibraryId();
    await putLibrary(id, snapshotFor());
    const picked = (await getDailyCard(id)).payload.card!.id;

    // Delete and restore, back and forth, with reads in between and alongside.
    const answers: DailyCardResponse[] = [];
    for (let round = 0; round < 4; round += 1) {
      const reads = Array.from({ length: 4 }, () => getDailyCard(id));
      await putLibrary(id, snapshotFor(round % 2 === 0 ? [picked] : []));
      answers.push(...(await Promise.all(reads)).map((answer) => answer.payload));
    }
    await putLibrary(id, snapshotFor());
    const settled = (await getDailyCard(id)).payload.card?.id;
    const later = await Promise.all(Array.from({ length: 4 }, () => getDailyCard(id)));
    expect(new Set(later.map((answer) => answer.payload.card?.id))).toEqual(new Set([settled]));

    // At most the one replacement the first deletion called for.
    const seen = new Set(answers.map((answer) => answer.card?.id));
    seen.add(settled);
    seen.delete(picked);
    expect(seen.size).toBeLessThanOrEqual(1);
  });
});
