import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import handler from "serve-handler";
import {
  isCanonicalDateKey,
  oldestCanonicalDateKey,
  parseDateKey,
  DailyCardConflictError,
  resolveCanonicalDailyCard,
  resolveDailyCard,
  toDateKey,
} from "./server-daily-card.mjs";
import { parseRecentLimit, resolveRecentCards } from "./server-recent-cards.mjs";
import { clientAddress, createRateLimiter, readLimit } from "./server-rate-limit.mjs";
import { countSnapshot, shouldArchive } from "./server-library-history.mjs";

process.on("uncaughtException", (error) => {
  console.error("Uncaught exception (kept alive):", error);
});
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection (kept alive):", reason);
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const distPath = join(__dirname, "dist");
const port = Number(process.env.PORT || 3000);
const libraryIdPattern = /^[A-Za-z0-9_-]{8,120}$/;
const shareIdPattern = /^[A-Za-z0-9_-]{10,120}$/;

/**
 * The shape `createSyncKey()` produces: an `fc_` prefix and at least 16 more
 * characters of randomness.
 *
 * This gates CREATING a library, not reading or updating one. `libraryIdPattern`
 * only asks whether an id looks like an id, so before this check anything from
 * `flashcards` to `password` opened a brand new cloud library that anyone could
 * guess — and since writes are an in-place upsert with no history, a guessed key
 * means an unrecoverable overwrite, not just a read.
 *
 * The bar is deliberately the prefix rather than a strict hex length: the
 * generator has a non-`randomUUID` fallback whose output is shorter and not hex,
 * and locking that out would leave those browsers unable to save at all. Every
 * memorable key someone might type by hand fails the prefix, which is the
 * accident actually worth preventing.
 */
const generatedLibraryIdPattern = /^fc_[A-Za-z0-9]{16,}$/;

/**
 * Escape hatch for deployments that intentionally seed installs onto one shared
 * library via `VITE_FLASHCARDS_SYNC_KEY` (see the README). That key is chosen by
 * the operator and need not look generated, so the check would otherwise block
 * the first save of a documented setup.
 */
const allowCustomLibraryIds = process.env.ALLOW_CUSTOM_LIBRARY_IDS === "true";

const requireLibraryRevision = process.env.REQUIRE_LIBRARY_REVISION === "true";

const mayCreateLibrary = (libraryId) =>
  allowCustomLibraryIds || generatedLibraryIdPattern.test(libraryId);
const memoryStore = new Map();
// libraryId -> earlier versions, oldest first. See library_history.
const memoryHistoryStore = new Map();

// Earlier versions kept per library (0 turns history off), and the minimum gap
// between two ordinary copies. See server-library-history.mjs for the policy.
const historyLimit = readLimit(process.env, "LIBRARY_HISTORY_LIMIT", 50);
const historyIntervalMs =
  readLimit(process.env, "LIBRARY_HISTORY_INTERVAL_MINUTES", 10) * 60 * 1000;
const memorySharedDeckStore = new Map();

// How long a new share link lives unless the request asks otherwise (0 = no
// expiry), and the longest a request may ask for.
const sharedDeckDefaultTtlDays = readLimit(process.env, "SHARED_DECK_TTL_DAYS", 0);
const sharedDeckMaxTtlDays = 365;
// libraryId -> Map(dateKey -> { deckId, cardId }). See daily_card_selections.
const memoryDailyCardStore = new Map();
const adminToken = process.env.ADMIN_TOKEN?.trim() || "";
const adminUsername = process.env.ADMIN_USERNAME?.trim() || "admin";
const adminSessionCookie = "flashcards_admin_session";
const adminSessionLifetimeSeconds = 8 * 60 * 60;
const adminListLimits = Object.freeze({ default: 100, max: 500 });

// Per-client request budgets. Each is overridable through the environment
// variable named beside it, and 0 turns that limit off. The defaults sit well
// above what one person syncing a library uses — auto-save waits 900 ms after
// each change, so even nonstop editing is about one save a second — while
// stopping scripted floods, mass library or share creation, and password
// guessing against /admin.
const minute = 60 * 1000;
const rateLimits = {
  // GET on a library, its card of the day or recent cards, or a shared deck.
  reads: createRateLimiter({
    limit: readLimit(process.env, "RATE_LIMIT_READS_PER_MINUTE", 300),
    windowMs: minute,
  }),
  // PUT on a library.
  writes: createRateLimiter({
    limit: readLimit(process.env, "RATE_LIMIT_WRITES_PER_MINUTE", 120),
    windowMs: minute,
  }),
  // Brand-new cloud libraries. Saving to one that exists never counts.
  libraryCreates: createRateLimiter({
    limit: readLimit(process.env, "RATE_LIMIT_LIBRARY_CREATES_PER_HOUR", 20),
    windowMs: 60 * minute,
  }),
  // New share links.
  shareCreates: createRateLimiter({
    limit: readLimit(process.env, "RATE_LIMIT_SHARE_CREATES_PER_HOUR", 30),
    windowMs: 60 * minute,
  }),
  // Failed admin sign-ins. Only failures count, and a success clears them.
  adminLoginFailures: createRateLimiter({
    limit: readLimit(process.env, "RATE_LIMIT_ADMIN_LOGIN_FAILURES", 5),
    windowMs: 15 * minute,
  }),
};

// Prune expired counters so idle clients don't accumulate. unref() keeps the
// timer from holding the process open.
setInterval(() => {
  for (const limiter of Object.values(rateLimits)) limiter.prune();
}, 5 * minute).unref();

// Railway (and most hosts) sit behind a proxy, so the client address comes
// from X-Forwarded-For there. TRUST_PROXY=true/false overrides the guess.
const trustProxy =
  process.env.TRUST_PROXY === "true" ||
  (process.env.TRUST_PROXY !== "false" &&
    Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_ENVIRONMENT_NAME));

/** Counts one request against `limiter`; false once the client is over it. */
const isWithinRateLimit = (limiter, request) =>
  limiter.limit === 0 || limiter.hit(clientAddress(request, trustProxy)).allowed;

const sendRateLimited = (response, limiter, request, message) => {
  const verdict = limiter.peek(clientAddress(request, trustProxy));
  response.setHeader("Retry-After", String(verdict.retryAfterSeconds));
  return sendJson(response, 429, {
    error: "rate_limited",
    message,
    retryAfterSeconds: verdict.retryAfterSeconds,
  });
};

let pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 5000,
      query_timeout: 8000,
    })
  : null;

const allowMemoryStorage = process.env.ALLOW_MEMORY_STORAGE === "true";
const isProduction = process.env.NODE_ENV === "production";

let storageKind = pool ? "postgres" : "memory";
let dbInitFailed = false;

// A production server with no DATABASE_URL would otherwise accept every cloud
// save into process memory and silently drop it on the next restart or deploy.
// Refuse the API instead (health reports 503), exactly as when the database is
// configured but unreachable. ALLOW_MEMORY_STORAGE=true is the deliberate opt-in.
if (!pool && isProduction && !allowMemoryStorage) {
  console.error(
    "DATABASE_URL is required in production. Set ALLOW_MEMORY_STORAGE=true to allow in-memory storage.",
  );
  dbInitFailed = true;
  storageKind = "unavailable";
}

const initializeDatabase = async () => {
  if (!pool) {
    return;
  }

  const activePool = pool;

  if (!activePool) {
    return;
  }

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS library_snapshots (
      library_id TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      revision INTEGER NOT NULL DEFAULT 1
    )
  `);

  await activePool.query(`
    ALTER TABLE library_snapshots
    ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1
  `);

  // The canonical Card of the Day: one row per library per date, holding only
  // which card was picked. Kept out of library_snapshots on purpose — writing it
  // there would bump the library's revision and turn every device's next save
  // into a conflict, all for a value no device edits.
  await activePool.query(`
    CREATE TABLE IF NOT EXISTS daily_card_selections (
      library_id TEXT NOT NULL,
      date_key TEXT NOT NULL,
      deck_id TEXT NOT NULL,
      card_id TEXT NOT NULL,
      selected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (library_id, date_key)
    )
  `);

  // Earlier versions of each library, so a bad save can be undone. Rows are
  // copies of library_snapshots taken just before an update replaced them;
  // the counts are stored so listing versions never parses the JSON.
  await activePool.query(`
    CREATE TABLE IF NOT EXISTS library_history (
      library_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      section_count INTEGER NOT NULL,
      deck_count INTEGER NOT NULL,
      card_count INTEGER NOT NULL,
      PRIMARY KEY (library_id, revision)
    )
  `);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS shared_decks (
      share_id TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // A share is revoked with the manage token handed to whoever created it;
  // only its hash is stored. Links created before this have none and can only
  // be removed by an admin. expires_at is null for links that never expire.
  await activePool.query(`
    ALTER TABLE shared_decks
    ADD COLUMN IF NOT EXISTS manage_token_hash TEXT,
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ
  `);
};

const initDbPromise = initializeDatabase();
const initTimeoutPromise = new Promise((_, reject) =>
  setTimeout(() => reject(new Error("Database connection timed out")), 9000),
);

// Suppress unhandled rejections from whichever promise loses the race
initDbPromise.catch(() => {});
initTimeoutPromise.catch(() => {});

const databaseReady = Promise.race([initDbPromise, initTimeoutPromise]).catch((error) => {
  console.error("Failed to initialize Postgres storage", error);
  pool?.end().catch((endError) => {
    console.error("Failed to close unavailable Postgres pool", endError);
  });
  pool = null;

  if (isProduction && !allowMemoryStorage) {
    console.error(
      "DATABASE_URL is required in production. Set ALLOW_MEMORY_STORAGE=true to allow in-memory fallback.",
    );
    dbInitFailed = true;
    storageKind = "unavailable";
    return;
  }

  console.warn("Using in-memory storage fallback. Data will be lost on server restart.");
  storageKind = "memory";
});

const sendJson = (response, statusCode, payload) => {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(payload));
};

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

const constantTimeStringEqual = (expected, presented) => {
  if (typeof expected !== "string" || typeof presented !== "string") {
    return false;
  }

  const expectedBuffer = Buffer.from(expected, "utf8");
  const presentedBuffer = Buffer.from(presented, "utf8");

  if (expectedBuffer.length !== presentedBuffer.length) {
    return false;
  }

  return timingSafeEqual(expectedBuffer, presentedBuffer);
};

// Ceilings are abuse guards, not editorial limits: real libraries have decks
// well past a thousand cards, and rejecting one deck rejects the whole
// snapshot, so a too-tight cap silently strands every device on that key.
// The 10 MB body cap in readJsonBody() remains the real backstop.
const contentLimits = Object.freeze({
  sections: 50,
  decksPerSection: 250,
  cardsPerDeck: 5000,
  progressEntries: 5000,
  // Every card in a deck can be marked known, so this must track cardsPerDeck.
  knownIdsPerDeck: 5000,
  recentDeckIds: 100,
  // Tombstones are one small entry per deleted item and expire after 90 days,
  // so these only need to be wide enough for a heavy pruning session.
  tombstoneEntries: 10000,
  // A card tombstone key is "<deckId>::<cardId>".
  tombstoneKeyLength: 250,
  pinnedDeckIds: 5000,
  deckLastViewedEntries: 5000,
  idLength: 120,
  titleLength: 200,
  subtitleLength: 500,
  descriptionLength: 1000,
  termLength: 500,
  definitionLength: 4000,
  timestampLength: 100,
});

const accentColors = new Set(["blue", "purple", "green", "red", "amber"]);

const valid = { ok: true };
const invalid = (message) => ({ ok: false, message });

const validateString = (value, path, maxLength) => {
  if (typeof value !== "string") {
    return invalid(`${path} must be a string.`);
  }

  if (value.length > maxLength) {
    return invalid(`${path} must be ${maxLength} characters or fewer.`);
  }

  return valid;
};

const validateStringArray = (value, path, maxItems, maxLength) => {
  if (!Array.isArray(value)) {
    return invalid(`${path} must be an array.`);
  }

  if (value.length > maxItems) {
    return invalid(`${path} cannot contain more than ${maxItems} items.`);
  }

  for (let index = 0; index < value.length; index += 1) {
    const result = validateString(value[index], `${path}[${index}]`, maxLength);
    if (!result.ok) return result;
  }

  return valid;
};

const validateFlashcard = (value, path) => {
  if (!isRecord(value)) {
    return invalid(`${path} must be an object.`);
  }

  const fields = [
    ["id", contentLimits.idLength],
    ["term", contentLimits.termLength],
    ["definition", contentLimits.definitionLength],
  ];

  for (const [field, maxLength] of fields) {
    const result = validateString(value[field], `${path}.${field}`, maxLength);
    if (!result.ok) return result;
  }

  return valid;
};

const validateDeck = (value, path) => {
  if (!isRecord(value)) {
    return invalid(`${path} must be an object.`);
  }

  const fields = [
    ["id", contentLimits.idLength],
    ["title", contentLimits.titleLength],
    ["subtitle", contentLimits.subtitleLength],
  ];

  for (const [field, maxLength] of fields) {
    const result = validateString(value[field], `${path}.${field}`, maxLength);
    if (!result.ok) return result;
  }

  if (!Array.isArray(value.cards)) {
    return invalid(`${path}.cards must be an array.`);
  }

  if (value.cards.length > contentLimits.cardsPerDeck) {
    // Name the deck: an index path alone leaves no way to find the offender in
    // a library with hundreds of decks.
    const deckLabel = typeof value.title === "string" && value.title ? ` ("${value.title}")` : "";
    return invalid(
      `${path}${deckLabel}.cards has ${value.cards.length} cards, more than the ${contentLimits.cardsPerDeck} allowed per deck.`,
    );
  }

  for (let index = 0; index < value.cards.length; index += 1) {
    const result = validateFlashcard(value.cards[index], `${path}.cards[${index}]`);
    if (!result.ok) return result;
  }

  return valid;
};

const validateDeckSection = (value, path) => {
  if (!isRecord(value)) {
    return invalid(`${path} must be an object.`);
  }

  const fields = [
    ["id", contentLimits.idLength],
    ["title", contentLimits.titleLength],
    ["description", contentLimits.descriptionLength],
  ];

  for (const [field, maxLength] of fields) {
    const result = validateString(value[field], `${path}.${field}`, maxLength);
    if (!result.ok) return result;
  }

  if (!Array.isArray(value.decks)) {
    return invalid(`${path}.decks must be an array.`);
  }

  if (value.decks.length > contentLimits.decksPerSection) {
    const sectionLabel =
      typeof value.title === "string" && value.title ? ` ("${value.title}")` : "";
    return invalid(
      `${path}${sectionLabel}.decks has ${value.decks.length} decks, more than the ${contentLimits.decksPerSection} allowed per section.`,
    );
  }

  for (let index = 0; index < value.decks.length; index += 1) {
    const result = validateDeck(value.decks[index], `${path}.decks[${index}]`);
    if (!result.ok) return result;
  }

  return valid;
};

const validateSharedDeckSection = (value, path) => {
  if (!isRecord(value)) {
    return invalid(`${path} must be an object.`);
  }

  const fields = [
    ["id", contentLimits.idLength],
    ["title", contentLimits.titleLength],
    ["description", contentLimits.descriptionLength],
  ];

  for (const [field, maxLength] of fields) {
    const result = validateString(value[field], `${path}.${field}`, maxLength);
    if (!result.ok) return result;
  }

  return valid;
};

/** A map of id -> epoch-ms timestamp, as used by tombstones and deckLastViewed. */
const validateTimestampMap = (value, path, maxEntries, maxKeyLength) => {
  if (!isRecord(value)) {
    return invalid(`${path} must be an object.`);
  }

  const entries = Object.entries(value);
  if (entries.length > maxEntries) {
    return invalid(`${path} cannot contain more than ${maxEntries} entries.`);
  }

  for (const [key, timestamp] of entries) {
    const keyResult = validateString(key, `${path} key`, maxKeyLength);
    if (!keyResult.ok) return keyResult;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) {
      return invalid(`${path}.${key} must be a finite number.`);
    }
  }

  return valid;
};

/** Spaced-repetition schedules, keyed by card id. One entry per card at most. */
const validateReviews = (value, path) => {
  if (!isRecord(value)) {
    return invalid(`${path} must be an object.`);
  }

  const entries = Object.entries(value);
  if (entries.length > contentLimits.cardsPerDeck) {
    return invalid(`${path} cannot contain more than ${contentLimits.cardsPerDeck} entries.`);
  }

  for (const [cardId, state] of entries) {
    const idResult = validateString(cardId, `${path} card id`, contentLimits.idLength);
    if (!idResult.ok) return idResult;

    if (!isRecord(state)) {
      return invalid(`${path}.${cardId} must be an object.`);
    }

    for (const field of ["due", "interval", "ease", "reps", "lapses", "lastReviewedAt"]) {
      if (typeof state[field] !== "number" || !Number.isFinite(state[field])) {
        return invalid(`${path}.${cardId}.${field} must be a finite number.`);
      }
    }
  }

  return valid;
};

const validateDeckProgress = (value, path) => {
  if (!isRecord(value)) {
    return invalid(`${path} must be an object.`);
  }

  const currentCardResult = validateString(
    value.currentCardId,
    `${path}.currentCardId`,
    contentLimits.idLength,
  );
  if (!currentCardResult.ok) return currentCardResult;

  const knownIdsResult = validateStringArray(
    value.knownIds,
    `${path}.knownIds`,
    contentLimits.knownIdsPerDeck,
    contentLimits.idLength,
  );
  if (!knownIdsResult.ok) return knownIdsResult;

  if (typeof value.isFlipped !== "boolean") {
    return invalid(`${path}.isFlipped must be a boolean.`);
  }

  if (value.studyMode !== "all" && value.studyMode !== "remaining") {
    return invalid(`${path}.studyMode must be "all" or "remaining".`);
  }

  if ("reviews" in value && value.reviews !== undefined) {
    const reviewsResult = validateReviews(value.reviews, `${path}.reviews`);
    if (!reviewsResult.ok) return reviewsResult;
  }

  if ("knownUpdatedAt" in value && value.knownUpdatedAt !== undefined) {
    const knownStampsResult = validateTimestampMap(
      value.knownUpdatedAt,
      `${path}.knownUpdatedAt`,
      // One entry per card at most, same ceiling as knownIds itself.
      contentLimits.knownIdsPerDeck,
      contentLimits.idLength,
    );
    if (!knownStampsResult.ok) return knownStampsResult;
  }

  for (const field of ["positionUpdatedAt", "resetAt", "updatedAt"]) {
    if (field in value && value[field] !== undefined) {
      if (typeof value[field] !== "number" || !Number.isFinite(value[field])) {
        return invalid(`${path}.${field} must be a finite number.`);
      }
    }
  }

  return valid;
};

const validateTombstones = (value) => {
  if (!isRecord(value)) {
    return invalid("tombstones must be an object.");
  }

  for (const field of ["sections", "decks", "cards"]) {
    const result = validateTimestampMap(
      value[field],
      `tombstones.${field}`,
      contentLimits.tombstoneEntries,
      contentLimits.tombstoneKeyLength,
    );
    if (!result.ok) return result;
  }

  return valid;
};

const validateSyncedPreferences = (value) => {
  if (!isRecord(value)) {
    return invalid("preferences must be an object.");
  }

  const pinnedResult = validateStringArray(
    value.pinnedDeckIds,
    "preferences.pinnedDeckIds",
    contentLimits.pinnedDeckIds,
    contentLimits.idLength,
  );
  if (!pinnedResult.ok) return pinnedResult;

  if (!Array.isArray(value.recentDecks)) {
    return invalid("preferences.recentDecks must be an array.");
  }

  if (value.recentDecks.length > contentLimits.recentDeckIds) {
    return invalid(
      `preferences.recentDecks cannot contain more than ${contentLimits.recentDeckIds} items.`,
    );
  }

  for (let index = 0; index < value.recentDecks.length; index += 1) {
    const entry = value.recentDecks[index];
    const path = `preferences.recentDecks[${index}]`;
    if (!isRecord(entry)) {
      return invalid(`${path} must be an object.`);
    }
    const idResult = validateString(entry.id, `${path}.id`, contentLimits.idLength);
    if (!idResult.ok) return idResult;
    if (typeof entry.viewedAt !== "number" || !Number.isFinite(entry.viewedAt)) {
      return invalid(`${path}.viewedAt must be a finite number.`);
    }
  }

  const lastViewedResult = validateTimestampMap(
    value.deckLastViewed,
    "preferences.deckLastViewed",
    contentLimits.deckLastViewedEntries,
    contentLimits.idLength,
  );
  if (!lastViewedResult.ok) return lastViewedResult;

  if (value.theme !== "light" && value.theme !== "dark") {
    return invalid('preferences.theme must be "light" or "dark".');
  }

  if (!accentColors.has(value.accentColor)) {
    return invalid(`preferences.accentColor must be one of ${[...accentColors].join(", ")}.`);
  }

  if (typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt)) {
    return invalid("preferences.updatedAt must be a finite number.");
  }

  return valid;
};

const validateLibrarySnapshot = (value) => {
  if (!isRecord(value)) {
    return invalid("The uploaded library backup must be an object.");
  }

  // Version 1 is still accepted so a device that has not been reloaded since
  // the tombstone/preferences upgrade can keep syncing; it just carries none
  // of the version 2 fields.
  if (value.version !== 1 && value.version !== 2) {
    return invalid("The uploaded library backup must use snapshot version 1 or 2.");
  }

  const exportedAtResult = validateString(
    value.exportedAt,
    "exportedAt",
    contentLimits.timestampLength,
  );
  if (!exportedAtResult.ok) return exportedAtResult;

  if (!Array.isArray(value.librarySections)) {
    return invalid("librarySections must be an array.");
  }

  if (value.librarySections.length > contentLimits.sections) {
    return invalid(`librarySections cannot contain more than ${contentLimits.sections} sections.`);
  }

  for (let index = 0; index < value.librarySections.length; index += 1) {
    const result = validateDeckSection(value.librarySections[index], `librarySections[${index}]`);
    if (!result.ok) return result;
  }

  if (!isRecord(value.deckProgress)) {
    return invalid("deckProgress must be an object.");
  }

  const progressEntries = Object.entries(value.deckProgress);
  if (progressEntries.length > contentLimits.progressEntries) {
    return invalid(`deckProgress cannot contain more than ${contentLimits.progressEntries} decks.`);
  }

  for (const [deckId, progress] of progressEntries) {
    const deckIdResult = validateString(deckId, "deckProgress deck id", contentLimits.idLength);
    if (!deckIdResult.ok) return deckIdResult;
    const result = validateDeckProgress(progress, `deckProgress.${deckId}`);
    if (!result.ok) return result;
  }

  const selectedDeckResult = validateString(
    value.selectedDeckId,
    "selectedDeckId",
    contentLimits.idLength,
  );
  if (!selectedDeckResult.ok) return selectedDeckResult;

  if ("recentDeckIds" in value) {
    const recentDeckIdsResult = validateStringArray(
      value.recentDeckIds,
      "recentDeckIds",
      contentLimits.recentDeckIds,
      contentLimits.idLength,
    );
    if (!recentDeckIdsResult.ok) return recentDeckIdsResult;
  }

  if (value.version === 2) {
    const tombstonesResult = validateTombstones(value.tombstones);
    if (!tombstonesResult.ok) return tombstonesResult;

    const preferencesResult = validateSyncedPreferences(value.preferences);
    if (!preferencesResult.ok) return preferencesResult;
  }

  return valid;
};

const validateSharedDeckRequest = (value) => {
  if (!isRecord(value)) {
    return invalid("The shared deck request must be an object.");
  }

  const deckResult = validateDeck(value.deck, "deck");
  if (!deckResult.ok) return deckResult;

  return validateSharedDeckSection(value.section, "section");
};

const validateSharedDeckSnapshot = (value) => {
  if (!isRecord(value)) {
    return invalid("The shared deck snapshot must be an object.");
  }

  if (value.version !== 1) {
    return invalid("The shared deck snapshot must use version 1.");
  }

  const sharedAtResult = validateString(value.sharedAt, "sharedAt", contentLimits.timestampLength);
  if (!sharedAtResult.ok) return sharedAtResult;

  const deckResult = validateDeck(value.deck, "deck");
  if (!deckResult.ok) return deckResult;

  return validateSharedDeckSection(value.section, "section");
};

const readJsonBody = async (request) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let totalLength = 0;

    request.on("data", (chunk) => {
      totalLength += chunk.length;

      if (totalLength > 10 * 1024 * 1024) {
        reject(new Error("Request body exceeded 10 MB."));
        // Drain and abort without destroying the socket so we can still send a response
        request.resume();
        return;
      }

      chunks.push(chunk);
    });

    request.on("end", () => {
      try {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        resolve(rawBody ? JSON.parse(rawBody) : {});
      } catch (error) {
        reject(error);
      }
    });

    request.on("error", reject);
  });

const createShareId = () => randomBytes(18).toString("base64url");

const getLibrarySnapshot = async (libraryId) => {
  if (!pool) {
    return memoryStore.get(libraryId) ?? null;
  }

  await databaseReady;

  if (!pool) {
    return memoryStore.get(libraryId) ?? null;
  }

  const result = await pool.query(
    `
      SELECT data, updated_at, revision
      FROM library_snapshots
      WHERE library_id = $1
    `,
    [libraryId],
  );

  if (!result.rowCount) {
    return null;
  }

  return {
    snapshot: result.rows[0].data,
    updatedAt: result.rows[0].updated_at,
    revision: result.rows[0].revision,
  };
};

const archiveInMemory = (libraryId, outgoing, incoming) => {
  if (historyLimit === 0) return;
  const versions = memoryHistoryStore.get(libraryId) ?? [];
  const newest = versions[versions.length - 1];
  const now = Date.now();
  if (
    !shouldArchive({
      outgoing: outgoing.snapshot,
      incoming,
      lastArchivedAt: newest ? newest.archivedAt : null,
      now,
      intervalMs: historyIntervalMs,
    })
  ) {
    return;
  }
  versions.push({ ...outgoing, archivedAt: now, counts: countSnapshot(outgoing.snapshot) });
  memoryHistoryStore.set(libraryId, versions.slice(-historyLimit));
};

const saveToMemory = (libraryId, snapshot, expectedRevision, allowCreate) => {
  const existing = memoryStore.get(libraryId);
  if (!existing && !allowCreate) {
    return { rejected: true };
  }
  const currentRevision = existing?.revision ?? 0;
  if (expectedRevision !== null && currentRevision !== expectedRevision) {
    return { conflict: true, current: existing ?? null };
  }
  if (existing) archiveInMemory(libraryId, existing, snapshot);
  const nextRevision = currentRevision + 1;
  const updatedAt = new Date().toISOString();
  const record = { snapshot, updatedAt, revision: nextRevision };
  memoryStore.set(libraryId, record);
  return { ...record, created: !existing };
};

/**
 * Copies the outgoing version of a library into library_history when the
 * retention policy says to, then trims the library's history to the limit.
 * Runs inside the caller's transaction, with the library row locked.
 */
const archiveInPostgres = async (client, libraryId, current, incoming) => {
  if (historyLimit === 0) return;
  const newest = await client.query(
    `SELECT MAX(archived_at) AS archived_at FROM library_history WHERE library_id = $1`,
    [libraryId],
  );
  const lastArchivedAt = newest.rows[0]?.archived_at
    ? new Date(newest.rows[0].archived_at).getTime()
    : null;
  if (
    !shouldArchive({
      outgoing: current.data,
      incoming,
      lastArchivedAt,
      now: Date.now(),
      intervalMs: historyIntervalMs,
    })
  ) {
    return;
  }
  const counts = countSnapshot(current.data);
  await client.query(
    `
      INSERT INTO library_history
        (library_id, revision, data, updated_at, section_count, deck_count, card_count)
      VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)
      ON CONFLICT (library_id, revision) DO NOTHING
    `,
    [
      libraryId,
      current.revision,
      JSON.stringify(current.data),
      current.updated_at,
      counts.sections,
      counts.decks,
      counts.cards,
    ],
  );
  await client.query(
    `
      DELETE FROM library_history
      WHERE library_id = $1
        AND revision NOT IN (
          SELECT revision FROM library_history
          WHERE library_id = $1
          ORDER BY revision DESC
          LIMIT $2
        )
    `,
    [libraryId, historyLimit],
  );
};

const listLibraryHistory = async (libraryId) => {
  const toEntry = (revision, updatedAt, counts) => ({
    revision,
    updatedAt,
    sectionCount: counts.sections,
    deckCount: counts.decks,
    cardCount: counts.cards,
  });

  await databaseReady;
  if (!pool) {
    return (memoryHistoryStore.get(libraryId) ?? [])
      .map((version) => toEntry(version.revision, version.updatedAt, version.counts))
      .reverse();
  }

  const result = await pool.query(
    `
      SELECT revision, updated_at, section_count, deck_count, card_count
      FROM library_history
      WHERE library_id = $1
      ORDER BY revision DESC
    `,
    [libraryId],
  );
  return result.rows.map((row) =>
    toEntry(row.revision, row.updated_at, {
      sections: row.section_count,
      decks: row.deck_count,
      cards: row.card_count,
    }),
  );
};

const getLibraryHistoryVersion = async (libraryId, revision) => {
  await databaseReady;
  if (!pool) {
    const version = (memoryHistoryStore.get(libraryId) ?? []).find(
      (entry) => entry.revision === revision,
    );
    return version
      ? { snapshot: version.snapshot, updatedAt: version.updatedAt, revision: version.revision }
      : null;
  }

  const result = await pool.query(
    `SELECT data, updated_at, revision FROM library_history WHERE library_id = $1 AND revision = $2`,
    [libraryId, revision],
  );
  if (!result.rowCount) return null;
  return {
    snapshot: result.rows[0].data,
    updatedAt: result.rows[0].updated_at,
    revision: result.rows[0].revision,
  };
};

const saveLibrarySnapshot = async (
  libraryId,
  snapshot,
  expectedRevision = null,
  allowCreate = true,
) => {
  if (!pool) {
    return saveToMemory(libraryId, snapshot, expectedRevision, allowCreate);
  }

  await databaseReady;

  if (!pool) {
    return saveToMemory(libraryId, snapshot, expectedRevision, allowCreate);
  }

  const toRecord = (row) => ({
    snapshot: row.data,
    updatedAt: row.updated_at,
    revision: row.revision,
  });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      `SELECT data, updated_at, revision FROM library_snapshots WHERE library_id = $1 FOR UPDATE`,
      [libraryId],
    );

    if (existing.rowCount) {
      const current = existing.rows[0];

      if (expectedRevision !== null && current.revision !== expectedRevision) {
        await client.query("ROLLBACK");
        return { conflict: true, current: toRecord(current) };
      }

      await archiveInPostgres(client, libraryId, current, snapshot);

      // The row is locked FOR UPDATE, so nothing can change it between the
      // check above and this write.
      const result = await client.query(
        `
          UPDATE library_snapshots
          SET data = $2::jsonb, updated_at = NOW(), revision = revision + 1
          WHERE library_id = $1
          RETURNING updated_at, revision
        `,
        [libraryId, JSON.stringify(snapshot)],
      );
      await client.query("COMMIT");

      return {
        snapshot,
        updatedAt: result.rows[0].updated_at,
        revision: result.rows[0].revision,
        created: false,
      };
    }

    if (!allowCreate) {
      await client.query("ROLLBACK");
      return { rejected: true };
    }

    if (expectedRevision !== null && expectedRevision !== 0) {
      // The caller believes a library exists that does not (deleted by an
      // admin, say). Let it merge against nothing rather than recreate blind.
      await client.query("ROLLBACK");
      return { conflict: true, current: null };
    }

    // There is no row to lock yet, so two first saves can both get here. DO
    // NOTHING makes the loser's insert a no-op (Postgres waits for the winner
    // to commit before deciding), and the loser then reports a conflict with
    // the winner's snapshot instead of overwriting it.
    const inserted = await client.query(
      `
        INSERT INTO library_snapshots (library_id, data, updated_at, revision)
        VALUES ($1, $2::jsonb, NOW(), 1)
        ON CONFLICT (library_id) DO NOTHING
        RETURNING updated_at, revision
      `,
      [libraryId, JSON.stringify(snapshot)],
    );

    if (!inserted.rowCount) {
      await client.query("ROLLBACK");
      const winner = await pool.query(
        `SELECT data, updated_at, revision FROM library_snapshots WHERE library_id = $1`,
        [libraryId],
      );
      return { conflict: true, current: winner.rowCount ? toRecord(winner.rows[0]) : null };
    }

    await client.query("COMMIT");

    return {
      snapshot,
      updatedAt: inserted.rows[0].updated_at,
      revision: inserted.rows[0].revision,
      created: true,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

const getDailyCardSelectionFromMemory = (libraryId, dateKey) =>
  memoryDailyCardStore.get(libraryId)?.get(dateKey) ?? null;

const claimDailyCardSelectionInMemory = (libraryId, dateKey, expected, next, revision) => {
  // Same rule as the Postgres claim: only against the library's newest revision.
  if ((memoryStore.get(libraryId)?.revision ?? null) !== revision) {
    return getDailyCardSelectionFromMemory(libraryId, dateKey);
  }
  let byDate = memoryDailyCardStore.get(libraryId);
  if (!byDate) {
    byDate = new Map();
    memoryDailyCardStore.set(libraryId, byDate);
  }
  const current = byDate.get(dateKey) ?? null;
  const matches = expected
    ? current?.deckId === expected.deckId && current?.cardId === expected.cardId
    : current === null;
  if (!matches) return current;

  const oldest = oldestCanonicalDateKey();
  for (const storedDateKey of byDate.keys()) {
    if (storedDateKey < oldest) byDate.delete(storedDateKey);
  }
  const stored = { deckId: next.deckId, cardId: next.cardId };
  byDate.set(dateKey, stored);
  return stored;
};

const getDailyCardSelection = async (libraryId, dateKey) => {
  if (!pool) return getDailyCardSelectionFromMemory(libraryId, dateKey);

  await databaseReady;

  if (!pool) return getDailyCardSelectionFromMemory(libraryId, dateKey);

  const result = await pool.query(
    `
      SELECT deck_id, card_id
      FROM daily_card_selections
      WHERE library_id = $1 AND date_key = $2
    `,
    [libraryId, dateKey],
  );

  if (!result.rowCount) return null;
  return { deckId: result.rows[0].deck_id, cardId: result.rows[0].card_id };
};

/**
 * Compare-and-swap on one library's pick for one date: writes `next` only if
 * what is stored still equals `expected` (null meaning nothing is stored yet)
 * and `revision` is still the library's newest revision, then returns whatever
 * is stored. Two first requests racing each other both come back with the
 * same row — one wrote it, the other read it.
 *
 * The revision check takes a share lock on the library's row, so it waits for
 * a save already in progress (saveLibrarySnapshot holds the row FOR UPDATE)
 * and then sees the revision that save committed; a save that starts after it
 * waits for the claim instead. Either way the pick is only ever decided
 * against the library as it really stands, never against a copy a save has
 * just replaced. Nothing is written to the library itself.
 */
const claimDailyCardSelection = async (libraryId, dateKey, expected, next, revision) => {
  if (!pool) return claimDailyCardSelectionInMemory(libraryId, dateKey, expected, next, revision);

  await databaseReady;

  if (!pool) return claimDailyCardSelectionInMemory(libraryId, dateKey, expected, next, revision);

  const result = expected
    ? await pool.query(
        `
          UPDATE daily_card_selections
          SET deck_id = $3, card_id = $4, selected_at = NOW()
          WHERE library_id = $1 AND date_key = $2 AND deck_id = $5 AND card_id = $6
            AND EXISTS (
              SELECT 1 FROM library_snapshots
              WHERE library_id = $1 AND revision = $7
              FOR SHARE
            )
          RETURNING deck_id, card_id
        `,
        [libraryId, dateKey, next.deckId, next.cardId, expected.deckId, expected.cardId, revision],
      )
    : await pool.query(
        `
          INSERT INTO daily_card_selections (library_id, date_key, deck_id, card_id)
          SELECT $1, $2, $3, $4
          WHERE EXISTS (
            SELECT 1 FROM library_snapshots
            WHERE library_id = $1 AND revision = $5
            FOR SHARE
          )
          ON CONFLICT (library_id, date_key) DO NOTHING
          RETURNING deck_id, card_id
        `,
        [libraryId, dateKey, next.deckId, next.cardId, revision],
      );

  if (!result.rowCount) return getDailyCardSelection(libraryId, dateKey);

  if (!expected) {
    // A new day's row is the moment to drop the days nobody can still be on.
    await pool
      .query(`DELETE FROM daily_card_selections WHERE library_id = $1 AND date_key < $2`, [
        libraryId,
        oldestCanonicalDateKey(),
      ])
      .catch((error) => console.error("Failed to prune old daily card picks", error));
  }

  return { deckId: result.rows[0].deck_id, cardId: result.rows[0].card_id };
};

const hashManageToken = (token) => createHash("sha256").update(token, "utf8").digest("hex");
const createManageToken = () => randomBytes(24).toString("base64url");

const isExpired = (expiresAt, now = Date.now()) =>
  expiresAt !== null && expiresAt !== undefined && new Date(expiresAt).getTime() <= now;

/** A live share link, or null when it never existed, was revoked or expired. */
const getSharedDeck = async (shareId) => {
  await databaseReady;

  if (!pool) {
    const record = memorySharedDeckStore.get(shareId);
    if (!record || isExpired(record.expiresAt)) return null;
    return record;
  }

  const result = await pool.query(
    `
      SELECT data, updated_at, expires_at, manage_token_hash
      FROM shared_decks
      WHERE share_id = $1 AND (expires_at IS NULL OR expires_at > NOW())
    `,
    [shareId],
  );

  if (!result.rowCount) {
    return null;
  }

  return {
    snapshot: result.rows[0].data,
    updatedAt: result.rows[0].updated_at,
    expiresAt: result.rows[0].expires_at,
    manageTokenHash: result.rows[0].manage_token_hash,
  };
};

const saveSharedDeck = async (shareId, snapshot, manageTokenHash, expiresAt) => {
  await databaseReady;

  if (!pool) {
    const updatedAt = new Date().toISOString();
    const record = { snapshot, updatedAt, expiresAt, manageTokenHash };
    memorySharedDeckStore.set(shareId, record);
    return record;
  }

  const result = await pool.query(
    `
      INSERT INTO shared_decks (share_id, data, updated_at, manage_token_hash, expires_at)
      VALUES ($1, $2::jsonb, NOW(), $3, $4)
      RETURNING updated_at
    `,
    [shareId, JSON.stringify(snapshot), manageTokenHash, expiresAt],
  );

  return {
    snapshot,
    updatedAt: result.rows[0].updated_at,
    expiresAt,
    manageTokenHash,
  };
};

const deleteSharedDeck = async (shareId) => {
  await databaseReady;

  if (!pool) {
    return memorySharedDeckStore.delete(shareId);
  }

  const result = await pool.query(`DELETE FROM shared_decks WHERE share_id = $1`, [shareId]);
  return result.rowCount > 0;
};

/** Deletes expired share links so abandoned snapshots don't pile up. */
const deleteExpiredSharedDecks = async () => {
  await databaseReady;

  if (!pool) {
    const now = Date.now();
    for (const [shareId, record] of memorySharedDeckStore) {
      if (isExpired(record.expiresAt, now)) memorySharedDeckStore.delete(shareId);
    }
    return;
  }

  await pool.query(`DELETE FROM shared_decks WHERE expires_at IS NOT NULL AND expires_at <= NOW()`);
};

setInterval(
  () => {
    deleteExpiredSharedDecks().catch((error) => {
      console.error("Failed to delete expired shared decks", error);
    });
  },
  60 * 60 * 1000,
).unref();

const parseCookies = (request) => {
  const cookieHeader = request.headers.cookie;
  if (typeof cookieHeader !== "string") return {};

  return Object.fromEntries(
    cookieHeader.split(";").flatMap((part) => {
      const separator = part.indexOf("=");
      if (separator < 1) return [];
      const name = part.slice(0, separator).trim();
      const value = part.slice(separator + 1).trim();
      return [[name, value]];
    }),
  );
};

const signAdminSession = (payload) =>
  createHmac("sha256", adminToken).update(payload).digest("base64url");

const createAdminSession = () => {
  const payload = Buffer.from(
    JSON.stringify({
      username: adminUsername,
      expiresAt: Date.now() + adminSessionLifetimeSeconds * 1000,
    }),
    "utf8",
  ).toString("base64url");

  return `${payload}.${signAdminSession(payload)}`;
};

const verifyAdminSession = (session) => {
  if (!adminToken || typeof session !== "string") return false;

  const separator = session.lastIndexOf(".");
  if (separator < 1) return false;

  const payload = session.slice(0, separator);
  const signature = session.slice(separator + 1);
  if (!constantTimeStringEqual(signAdminSession(payload), signature)) return false;

  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return (
      decoded?.username === adminUsername &&
      Number.isFinite(decoded?.expiresAt) &&
      decoded.expiresAt > Date.now()
    );
  } catch {
    return false;
  }
};

const isSecureRequest = (request) =>
  process.env.NODE_ENV === "production" ||
  String(request.headers["x-forwarded-proto"] ?? "")
    .split(",")[0]
    .trim() === "https";

const adminCookieHeader = (request, value, maxAge) =>
  [
    `${adminSessionCookie}=${value}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/api/admin",
    `Max-Age=${maxAge}`,
    isSecureRequest(request) ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");

/**
 * Supports the existing bearer token for scripts and an HttpOnly signed session
 * for the browser dashboard. Returns false whenever ADMIN_TOKEN is unset.
 */
const isAdminRequestAuthorized = (request) => {
  if (!adminToken) return false;

  const header = request.headers.authorization;
  const presented =
    typeof header === "string" && /^Bearer /i.test(header)
      ? header.slice(7).trim()
      : typeof request.headers["x-admin-token"] === "string"
        ? request.headers["x-admin-token"].trim()
        : "";

  if (presented && constantTimeStringEqual(adminToken, presented)) {
    return true;
  }

  return verifyAdminSession(parseCookies(request)[adminSessionCookie]);
};

const isSameOriginRequest = (request) => {
  const origin = request.headers.origin;
  if (!origin) return true;

  try {
    const originUrl = new URL(origin);
    return originUrl.host === request.headers.host;
  } catch {
    return false;
  }
};

/**
 * Reduces a snapshot to counts and deck titles only — never card terms or
 * definitions, so the admin listing stays a directory rather than a data dump.
 */
const summarizeSnapshot = (snapshot) => {
  const sections = Array.isArray(snapshot?.librarySections) ? snapshot.librarySections : [];
  const decks = [];
  let cardCount = 0;

  for (const section of sections) {
    const sectionDecks = Array.isArray(section?.decks) ? section.decks : [];

    for (const deck of sectionDecks) {
      const deckCardCount = Array.isArray(deck?.cards) ? deck.cards.length : 0;
      cardCount += deckCardCount;
      decks.push({
        sectionTitle: typeof section?.title === "string" ? section.title : "",
        deckId: typeof deck?.id === "string" ? deck.id : "",
        deckTitle: typeof deck?.title === "string" ? deck.title : "",
        cardCount: deckCardCount,
      });
    }
  }

  return {
    sectionCount: sections.length,
    deckCount: decks.length,
    cardCount,
    decks,
  };
};

const listLibrarySummaries = async (limit) => {
  if (!pool) {
    return [...memoryStore.entries()]
      .sort((a, b) => String(b[1].updatedAt).localeCompare(String(a[1].updatedAt)))
      .slice(0, limit)
      .map(([libraryId, record]) => ({
        libraryId,
        updatedAt: record.updatedAt,
        revision: record.revision,
        ...summarizeSnapshot(record.snapshot),
      }));
  }

  await databaseReady;

  if (!pool) {
    return listLibrarySummaries(limit);
  }

  const result = await pool.query(
    `
      SELECT library_id, data, updated_at, revision
      FROM library_snapshots
      ORDER BY updated_at DESC
      LIMIT $1
    `,
    [limit],
  );

  return result.rows.map((row) => ({
    libraryId: row.library_id,
    updatedAt: row.updated_at,
    revision: row.revision,
    ...summarizeSnapshot(row.data),
  }));
};

const deleteLibrarySnapshot = async (libraryId) => {
  if (!pool) {
    memoryDailyCardStore.delete(libraryId);
    memoryHistoryStore.delete(libraryId);
    return memoryStore.delete(libraryId);
  }

  await databaseReady;

  if (!pool) {
    memoryDailyCardStore.delete(libraryId);
    memoryHistoryStore.delete(libraryId);
    return memoryStore.delete(libraryId);
  }

  await pool.query(`DELETE FROM daily_card_selections WHERE library_id = $1`, [libraryId]);
  // Deleting a library is meant to remove its content, so its history goes too.
  await pool.query(`DELETE FROM library_history WHERE library_id = $1`, [libraryId]);

  const result = await pool.query(
    `
      DELETE FROM library_snapshots
      WHERE library_id = $1
      RETURNING library_id
    `,
    [libraryId],
  );

  return result.rowCount > 0;
};

const handleApiRequest = async (
  request,
  response,
  pathname,
  searchParams = new URLSearchParams(),
) => {
  if (pathname === "/api/health" && request.method === "GET") {
    const ok = !dbInitFailed;
    return sendJson(response, ok ? 200 : 503, {
      ok,
      storage: storageKind,
    });
  }

  if (dbInitFailed) {
    return sendJson(response, 503, {
      error: "database_unavailable",
      message:
        "The database is currently unavailable. Please check DATABASE_URL or set ALLOW_MEMORY_STORAGE=true.",
    });
  }

  if (pathname === "/api/admin/session") {
    if (!adminToken) {
      return sendJson(response, 404, {
        error: "not_found",
        message: "That API route does not exist.",
      });
    }

    if (request.method === "POST") {
      if (!isSameOriginRequest(request)) {
        return sendJson(response, 403, {
          error: "invalid_origin",
          message: "The admin login must come from this site.",
        });
      }

      const loginClient = clientAddress(request, trustProxy);
      const loginLimiter = rateLimits.adminLoginFailures;

      if (loginLimiter.limit > 0 && !loginLimiter.peek(loginClient).allowed) {
        return sendRateLimited(
          response,
          loginLimiter,
          request,
          "Too many failed sign-in attempts. Wait a few minutes and try again.",
        );
      }

      let credentials;
      try {
        credentials = await readJsonBody(request);
      } catch {
        return sendJson(response, 400, {
          error: "invalid_credentials",
          message: "Enter a valid username and password.",
        });
      }

      const validUsername = constantTimeStringEqual(
        adminUsername,
        typeof credentials?.username === "string" ? credentials.username.trim() : "",
      );
      const validPassword = constantTimeStringEqual(
        adminToken,
        typeof credentials?.password === "string" ? credentials.password : "",
      );

      if (!validUsername || !validPassword) {
        if (loginLimiter.limit > 0) loginLimiter.hit(loginClient);
        return sendJson(response, 401, {
          error: "invalid_credentials",
          message: "The username or password is incorrect.",
        });
      }

      loginLimiter.reset(loginClient);
      response.setHeader(
        "Set-Cookie",
        adminCookieHeader(request, createAdminSession(), adminSessionLifetimeSeconds),
      );
      return sendJson(response, 200, {
        authenticated: true,
        username: adminUsername,
      });
    }

    if (request.method === "DELETE") {
      if (!isSameOriginRequest(request)) {
        return sendJson(response, 403, {
          error: "invalid_origin",
          message: "The admin sign-out must come from this site.",
        });
      }

      response.setHeader("Set-Cookie", adminCookieHeader(request, "", 0));
      return sendJson(response, 200, { authenticated: false });
    }

    if (request.method === "GET") {
      if (!isAdminRequestAuthorized(request)) {
        return sendJson(response, 200, {
          authenticated: false,
        });
      }

      return sendJson(response, 200, {
        authenticated: true,
        username: adminUsername,
      });
    }

    return sendJson(response, 405, {
      error: "method_not_allowed",
      message: "Only GET, POST, and DELETE are supported for admin sessions.",
    });
  }

  if (pathname === "/api/admin/libraries") {
    if (!adminToken) {
      return sendJson(response, 404, {
        error: "not_found",
        message: "That API route does not exist.",
      });
    }

    if (!isAdminRequestAuthorized(request)) {
      response.setHeader("WWW-Authenticate", 'Bearer realm="flashcards-admin"');
      return sendJson(response, 401, {
        error: "unauthorized",
        message: "Send the admin token as an Authorization: Bearer header.",
      });
    }

    if (request.method !== "GET") {
      return sendJson(response, 405, {
        error: "method_not_allowed",
        message: "Only GET is supported for the admin library listing.",
      });
    }

    const rawLimit = searchParams.get("limit");
    let limit = adminListLimits.default;

    if (rawLimit !== null) {
      const parsed = Number.parseInt(rawLimit, 10);

      if (!Number.isFinite(parsed) || parsed < 1 || parsed > adminListLimits.max) {
        return sendJson(response, 400, {
          error: "invalid_limit",
          message: `limit must be an integer between 1 and ${adminListLimits.max}.`,
        });
      }

      limit = parsed;
    }

    const libraries = await listLibrarySummaries(limit);

    return sendJson(response, 200, {
      count: libraries.length,
      limit,
      storage: storageKind,
      libraries,
    });
  }

  const adminLibraryMatch = pathname.match(/^\/api\/admin\/libraries\/([A-Za-z0-9_-]{1,200})$/);

  if (adminLibraryMatch) {
    if (!adminToken) {
      return sendJson(response, 404, {
        error: "not_found",
        message: "That API route does not exist.",
      });
    }

    if (!isAdminRequestAuthorized(request)) {
      return sendJson(response, 401, {
        error: "unauthorized",
        message: "Sign in to the administration account.",
      });
    }

    if (request.method !== "DELETE") {
      return sendJson(response, 405, {
        error: "method_not_allowed",
        message: "Only DELETE is supported for an individual admin library record.",
      });
    }

    if (!isSameOriginRequest(request)) {
      return sendJson(response, 403, {
        error: "invalid_origin",
        message: "Library deletion must come from this site.",
      });
    }

    const libraryId = adminLibraryMatch[1];
    if (!libraryIdPattern.test(libraryId)) {
      return sendJson(response, 400, {
        error: "invalid_library_id",
        message:
          "Library IDs must be 8-120 characters long and use only letters, numbers, hyphens, or underscores.",
      });
    }

    if (request.headers["x-confirm-library-id"] !== libraryId) {
      return sendJson(response, 400, {
        error: "confirmation_required",
        message: "Confirm the exact library ID before deleting it.",
      });
    }

    const deleted = await deleteLibrarySnapshot(libraryId);
    if (!deleted) {
      return sendJson(response, 404, {
        error: "library_not_found",
        message: "That cloud library no longer exists.",
      });
    }

    return sendJson(response, 200, {
      deleted: true,
      libraryId,
    });
  }

  if (pathname === "/api/shared-decks" && request.method === "POST") {
    if (!isWithinRateLimit(rateLimits.shareCreates, request)) {
      return sendRateLimited(
        response,
        rateLimits.shareCreates,
        request,
        "Too many share links were created from this connection. Try again later.",
      );
    }

    const body = await readJsonBody(request);
    const validation = validateSharedDeckRequest(body);

    if (!validation.ok) {
      return sendJson(response, 400, {
        error: "invalid_shared_deck",
        message: validation.message,
      });
    }

    // Optional lifetime in whole days; absent means the server default.
    let ttlDays = sharedDeckDefaultTtlDays;
    if (body.expiresInDays !== undefined && body.expiresInDays !== null) {
      if (
        !Number.isInteger(body.expiresInDays) ||
        body.expiresInDays < 1 ||
        body.expiresInDays > sharedDeckMaxTtlDays
      ) {
        return sendJson(response, 400, {
          error: "invalid_shared_deck",
          message: `expiresInDays must be a whole number from 1 to ${sharedDeckMaxTtlDays}.`,
        });
      }
      ttlDays = body.expiresInDays;
    }
    const expiresAt =
      ttlDays > 0 ? new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString() : null;

    const shareId = createShareId();
    const manageToken = createManageToken();
    const snapshot = {
      version: 1,
      sharedAt: new Date().toISOString(),
      deck: body.deck,
      section: body.section,
    };
    const record = await saveSharedDeck(shareId, snapshot, hashManageToken(manageToken), expiresAt);

    return sendJson(response, 200, {
      shareId,
      // Returned only here, never stored in the clear: whoever holds it can
      // revoke the link.
      manageToken,
      expiresAt: record.expiresAt,
      snapshot: record.snapshot,
      updatedAt: record.updatedAt,
      storage: storageKind,
    });
  }

  // One read budget covers every public GET that takes a sync key or share id.
  if (
    request.method === "GET" &&
    (pathname.startsWith("/api/libraries/") || pathname.startsWith("/api/shared-decks/")) &&
    !isWithinRateLimit(rateLimits.reads, request)
  ) {
    return sendRateLimited(
      response,
      rateLimits.reads,
      request,
      "Too many requests from this connection. Wait a minute and try again.",
    );
  }

  const sharedDeckMatch = pathname.match(/^\/api\/shared-decks\/([A-Za-z0-9_-]{1,200})$/);

  if (sharedDeckMatch) {
    const shareId = sharedDeckMatch[1];

    if (!shareIdPattern.test(shareId)) {
      return sendJson(response, 400, {
        error: "invalid_share_id",
        message:
          "Share IDs must be 10-120 characters long and use only letters, numbers, hyphens, or underscores.",
      });
    }

    if (request.method === "DELETE") {
      const record = await getSharedDeck(shareId);

      if (!record) {
        return sendJson(response, 404, {
          error: "shared_deck_not_found",
          message: "That shared deck link no longer exists.",
        });
      }

      const presented = request.headers["x-share-token"];
      const mayRevoke =
        isAdminRequestAuthorized(request) ||
        (typeof presented === "string" &&
          typeof record.manageTokenHash === "string" &&
          constantTimeStringEqual(record.manageTokenHash, hashManageToken(presented)));

      if (!mayRevoke) {
        return sendJson(response, 403, {
          error: "share_token_invalid",
          message: "Only the device that created this link, or an admin, can stop sharing it.",
        });
      }

      await deleteSharedDeck(shareId);
      return sendJson(response, 200, { deleted: true, shareId });
    }

    if (request.method !== "GET") {
      return sendJson(response, 405, {
        error: "method_not_allowed",
        message: "Only GET and DELETE are supported for shared deck links.",
      });
    }

    const record = await getSharedDeck(shareId);

    if (!record || !validateSharedDeckSnapshot(record.snapshot).ok) {
      return sendJson(response, 404, {
        error: "shared_deck_not_found",
        message: "That shared deck link could not be found.",
      });
    }

    return sendJson(response, 200, {
      exists: true,
      shareId,
      snapshot: record.snapshot,
      updatedAt: record.updatedAt,
      expiresAt: record.expiresAt ?? null,
      storage: storageKind,
    });
  }

  // Card of the Day, as one card.
  //
  // Main Hub's Daily Dashboard shows the same card the home screen leads with,
  // and it has no business holding the library to work it out. This route
  // returns the card, its deck and its topic — nothing else. The sync key is
  // still the credential, exactly as it is for GET on the library itself.
  //
  // It is also the one source of truth for which card that is. The first
  // request for a date picks with pickDailyCard and stores the pick
  // (get-or-create: idempotent, and the only write is that one reference —
  // never the library, never its progress). Every later request that day, from
  // any device or from Main Hub, gets the same card back, however much has
  // been marked known since. A pick is only replaced if its card is deleted.
  // Days far from the server's own date (see isCanonicalDateKey) are never
  // anyone's today, so they are resolved fresh and nothing is stored.
  const dailyCardMatch = pathname.match(/^\/api\/libraries\/([A-Za-z0-9_-]{1,200})\/daily-card$/);

  if (dailyCardMatch) {
    const libraryId = dailyCardMatch[1];

    if (!libraryIdPattern.test(libraryId)) {
      return sendJson(response, 400, {
        error: "invalid_library_id",
        message:
          "Library IDs must be 8-120 characters long and use only letters, numbers, hyphens, or underscores.",
      });
    }

    if (request.method !== "GET") {
      return sendJson(response, 405, {
        error: "method_not_allowed",
        message: "Only GET is supported for the card of the day.",
      });
    }

    // The caller's calendar day, not the server's. Main Hub runs on Railway and
    // asks in Vancouver time; without this the card would turn over at whatever
    // hour the container happens to think it is.
    const requestedDate = searchParams.get("date");
    const dateKey = requestedDate === null ? toDateKey(new Date()) : parseDateKey(requestedDate);

    if (!dateKey) {
      return sendJson(response, 400, {
        error: "invalid_date",
        message: "date must be a real calendar day in YYYY-MM-DD form.",
      });
    }

    const record = await getLibrarySnapshot(libraryId);

    if (!record) {
      return sendJson(response, 200, {
        exists: false,
        dateKey,
        card: null,
        storage: storageKind,
      });
    }

    let resolved;
    try {
      resolved = isCanonicalDateKey(dateKey)
        ? await resolveCanonicalDailyCard(record, dateKey, {
            get: (key) => getDailyCardSelection(libraryId, key),
            claim: (key, expected, next, revision) =>
              claimDailyCardSelection(libraryId, key, expected, next, revision),
            load: () => getLibrarySnapshot(libraryId),
          })
        : resolveDailyCard(record.snapshot, dateKey);
    } catch (error) {
      if (!(error instanceof DailyCardConflictError)) throw error;
      // The library is being written faster than the pick can settle. Saying
      // so beats answering with a card other devices may not be shown.
      response.setHeader("Retry-After", "1");
      return sendJson(response, 503, { error: error.code, message: error.message });
    }

    if (!resolved) {
      return sendJson(response, 200, {
        exists: true,
        dateKey,
        card: null,
        storage: storageKind,
      });
    }

    return sendJson(response, 200, {
      exists: true,
      ...resolved,
      updatedAt: record.updatedAt,
      storage: storageKind,
    });
  }

  // The card the reader was last on in each of their most recently opened
  // decks, newest first — the home page's Recently viewed list, for Main Hub's
  // System Logs page. Read-only, and like the card of the day it returns the
  // deck, topic and card only, never the library.
  const recentCardsMatch = pathname.match(/^\/api\/libraries\/([A-Za-z0-9_-]{1,200})\/recent$/);

  if (recentCardsMatch) {
    const libraryId = recentCardsMatch[1];

    if (!libraryIdPattern.test(libraryId)) {
      return sendJson(response, 400, {
        error: "invalid_library_id",
        message:
          "Library IDs must be 8-120 characters long and use only letters, numbers, hyphens, or underscores.",
      });
    }

    if (request.method !== "GET") {
      return sendJson(response, 405, {
        error: "method_not_allowed",
        message: "Only GET is supported for recently viewed cards.",
      });
    }

    const record = await getLibrarySnapshot(libraryId);

    if (!record) {
      return sendJson(response, 200, { exists: false, items: [], storage: storageKind });
    }

    return sendJson(response, 200, {
      exists: true,
      items: resolveRecentCards(record.snapshot, parseRecentLimit(searchParams.get("limit"))),
      updatedAt: record.updatedAt,
      storage: storageKind,
    });
  }

  // Earlier versions of a library (see library_history). Like GET on the
  // library itself, the sync key is the credential: anyone who can read the
  // library can read what it used to hold. Read-only — restoring is a normal
  // save from the app, so it gets the usual revision checks and is itself
  // recorded in the history.
  const historyMatch = pathname.match(
    /^\/api\/libraries\/([A-Za-z0-9_-]{1,200})\/history(?:\/([0-9]{1,9}))?$/,
  );

  if (historyMatch) {
    const libraryId = historyMatch[1];

    if (!libraryIdPattern.test(libraryId)) {
      return sendJson(response, 400, {
        error: "invalid_library_id",
        message:
          "Library IDs must be 8-120 characters long and use only letters, numbers, hyphens, or underscores.",
      });
    }

    if (request.method !== "GET") {
      return sendJson(response, 405, {
        error: "method_not_allowed",
        message: "Only GET is supported for library history.",
      });
    }

    if (historyMatch[2] === undefined) {
      return sendJson(response, 200, {
        versions: await listLibraryHistory(libraryId),
        storage: storageKind,
      });
    }

    const version = await getLibraryHistoryVersion(libraryId, Number(historyMatch[2]));

    if (!version) {
      return sendJson(response, 404, {
        error: "version_not_found",
        message: "That earlier version of the library is no longer kept.",
      });
    }

    return sendJson(response, 200, { ...version, storage: storageKind });
  }

  const libraryMatch = pathname.match(/^\/api\/libraries\/([A-Za-z0-9_-]{1,200})$/);

  if (!libraryMatch) {
    return sendJson(response, 404, {
      error: "not_found",
      message: "That API route does not exist.",
    });
  }

  const libraryId = libraryMatch[1];

  if (!libraryIdPattern.test(libraryId)) {
    return sendJson(response, 400, {
      error: "invalid_library_id",
      message:
        "Library IDs must be 8-120 characters long and use only letters, numbers, hyphens, or underscores.",
    });
  }

  if (request.method === "GET") {
    const record = await getLibrarySnapshot(libraryId);

    if (!record) {
      return sendJson(response, 200, {
        exists: false,
        snapshot: null,
        revision: 0,
        storage: storageKind,
      });
    }

    return sendJson(response, 200, {
      exists: true,
      libraryId,
      snapshot: record.snapshot,
      updatedAt: record.updatedAt,
      revision: record.revision,
      storage: storageKind,
    });
  }

  if (request.method === "PUT") {
    if (!isWithinRateLimit(rateLimits.writes, request)) {
      return sendRateLimited(
        response,
        rateLimits.writes,
        request,
        "Too many saves from this connection. Wait a minute and try again.",
      );
    }

    let body;
    try {
      body = await readJsonBody(request);
    } catch (readError) {
      const msg = readError instanceof Error ? readError.message : String(readError);
      if (msg.includes("exceeded")) {
        return sendJson(response, 413, {
          error: "payload_too_large",
          message: msg,
        });
      }
      throw readError;
    }

    const validation = validateLibrarySnapshot(body);

    if (!validation.ok) {
      return sendJson(response, 400, {
        error: "invalid_snapshot",
        message: validation.message,
      });
    }

    const ifMatchHeader = request.headers["if-match"];
    let expectedRevision = null;
    if (typeof ifMatchHeader === "string" && ifMatchHeader.length > 0) {
      const parsed = Number.parseInt(ifMatchHeader.replace(/^"|"$/g, ""), 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return sendJson(response, 400, {
          error: "invalid_if_match",
          message: "If-Match must be a non-negative integer revision.",
        });
      }
      expectedRevision = parsed;
    }

    // Without If-Match a PUT replaces whatever is in the cloud, including
    // another device's unsynced changes. This app always sends it; set
    // REQUIRE_LIBRARY_REVISION=true once every other writer does too.
    if (expectedRevision === null && requireLibraryRevision) {
      return sendJson(response, 428, {
        error: "revision_required",
        message:
          "Send If-Match with the library revision you last loaded (0 for a new library). Load the library first if you do not have one.",
      });
    }

    const createClient = clientAddress(request, trustProxy);
    const createLimiter = rateLimits.libraryCreates;
    const withinCreateQuota = createLimiter.limit === 0 || createLimiter.peek(createClient).allowed;
    const record = await saveLibrarySnapshot(
      libraryId,
      body,
      expectedRevision,
      mayCreateLibrary(libraryId) && withinCreateQuota,
    );

    if (record.created && createLimiter.limit > 0) {
      createLimiter.hit(createClient);
    }

    if (record.rejected && mayCreateLibrary(libraryId) && !withinCreateQuota) {
      return sendRateLimited(
        response,
        createLimiter,
        request,
        "Too many new cloud libraries were created from this connection. Try again later.",
      );
    }

    if (record.rejected) {
      return sendJson(response, 403, {
        error: "library_id_not_generated",
        message:
          'New cloud libraries must use a key generated by the app. Open the sync panel and choose "New key", then save again.',
      });
    }

    if (record.conflict) {
      return sendJson(response, 409, {
        error: "revision_conflict",
        message:
          "The cloud library changed since you last loaded it. The current cloud version was returned so it can be merged.",
        current: record.current,
        storage: storageKind,
      });
    }

    return sendJson(response, 200, {
      libraryId,
      updatedAt: record.updatedAt,
      revision: record.revision,
      storage: storageKind,
    });
  }

  return sendJson(response, 405, {
    error: "method_not_allowed",
    message: "Only GET and PUT are supported for library sync.",
  });
};

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);

    if (url.pathname.startsWith("/api/")) {
      const apiPromise = handleApiRequest(request, response, url.pathname, url.searchParams);
      apiPromise.catch(() => {});
      const apiTimeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error("API request timed out")), 15000),
      );
      apiTimeout.catch(() => {});
      try {
        await Promise.race([apiPromise, apiTimeout]);
      } catch (apiError) {
        console.error("API request failed or timed out", apiError);
        if (!response.headersSent) {
          sendJson(response, 503, {
            error: "request_timeout",
            message: "The request took too long. Database may be unreachable.",
          });
        }
      }
      return;
    }

    await handler(request, response, {
      public: distPath,
      cleanUrls: true,
      rewrites: [
        {
          source: "**",
          destination: "/index.html",
        },
      ],
    });
  } catch (error) {
    console.error("Request failed", error);
    sendJson(response, 500, {
      error: "internal_error",
      message: "Something went wrong while handling this request.",
    });
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Serving ${distPath} with ${storageKind} storage on port ${port}`);
  if (storageKind === "memory") {
    console.warn("Cloud libraries are held in memory and will be lost when the server restarts.");
  }
});
