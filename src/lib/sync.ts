import { LibrarySnapshot } from "../data/librarySnapshot";
import { syncKeyPattern } from "./constants";
import { DailyCardRef, libraryFingerprint, parseCanonicalDailyCard } from "./dailyCard";

export const normalizeSyncKey = (value: string) => value.trim();
export const isSyncKeyValid = (value: string) => syncKeyPattern.test(value);

/**
 * Mints a sync key.
 *
 * The key is the only thing protecting a cloud library — anyone holding it can
 * read or overwrite that library — so every branch here has to be
 * cryptographically random. `randomUUID` is unavailable outside secure contexts
 * and on older Safari, hence the `getRandomValues` step before the last resort.
 *
 * The `fc_` prefix is load-bearing: the server requires it to CREATE a library,
 * which is what stops a hand-typed key like "flashcards" from opening a
 * guessable one.
 */
export class SecureRandomUnavailableError extends Error {
  constructor() {
    super(
      "This browser can't create a secure sync key. Update it, or paste a key from another device.",
    );
    this.name = "SecureRandomUnavailableError";
  }
}

/**
 * A new sync key: `fc_` and 24 hex characters from 12 bytes of Web Crypto
 * randomness, so 96 random bits.
 *
 * There is deliberately no fallback. A sync key is the only credential for a
 * library, so a predictable key from Math.random would be worse than none.
 * getRandomValues is in every browser this app runs on and, unlike
 * randomUUID, works outside secure contexts. (randomUUID was used before, but
 * its version and variant bits are fixed, so 24 of its hex characters carry
 * only 90 random bits.)
 */
export const createSyncKey = () => {
  // Typed as possibly-undefined: the DOM lib types it as always present.
  const webCrypto: Crypto | undefined = typeof crypto === "undefined" ? undefined : crypto;
  if (typeof webCrypto?.getRandomValues !== "function") {
    throw new SecureRandomUnavailableError();
  }
  const bytes = webCrypto.getRandomValues(new Uint8Array(12));
  return `fc_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
};

export const getFetchErrorMessage = async (response: Response) => {
  try {
    const payload = (await response.clone().json()) as { message?: string; error?: string };
    return payload.message ?? payload.error ?? `Request failed with ${response.status}.`;
  } catch {
    try {
      const message = (await response.text()).trim();
      if (message) return `${message} (${response.status})`;
    } catch {
      // fall through
    }
    return `Request failed with ${response.status}.`;
  }
};

export const fetchCloudSnapshot = async (activeSyncKey: string) => {
  const response = await fetch(`/api/libraries/${encodeURIComponent(activeSyncKey)}`);
  if (!response.ok) throw new Error(await getFetchErrorMessage(response));
  return (await response.json()) as {
    exists?: boolean;
    snapshot?: unknown;
    revision?: number;
    storage?: string;
  };
};

export type SaveOutcome =
  | { conflict: false; revision: number | null }
  | { conflict: true; current: { snapshot?: unknown; revision?: number } | null };

export const saveSnapshotToCloud = async (
  activeSyncKey: string,
  snapshot: LibrarySnapshot,
  expectedRevision: number | null,
): Promise<SaveOutcome> => {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (expectedRevision !== null) {
    headers["If-Match"] = String(expectedRevision);
  }
  const response = await fetch(`/api/libraries/${encodeURIComponent(activeSyncKey)}`, {
    method: "PUT",
    headers,
    body: JSON.stringify(snapshot),
  });
  if (response.status === 409) {
    const payload = (await response.json().catch(() => ({}))) as {
      current?: { snapshot?: unknown; revision?: number } | null;
    };
    return { conflict: true, current: payload.current ?? null };
  }
  if (!response.ok) throw new Error(await getFetchErrorMessage(response));
  const payload = (await response.json().catch(() => ({}))) as { revision?: number };
  return {
    conflict: false,
    revision: typeof payload.revision === "number" ? payload.revision : null,
  };
};

/**
 * The cloud's Card of the Day for `dateKey` — the same answer Main Hub's Daily
 * Dashboard gets. Only ids are kept: the card is shown from this device's own
 * copy of the library, so a renamed deck reads the way it does here. The
 * answer is stamped with the library it came from (see libraryFingerprint), so
 * it can never pass for another library's pick.
 */
export const fetchCanonicalDailyCard = async (
  activeSyncKey: string,
  dateKey: string,
): Promise<DailyCardRef | null> => {
  const response = await fetch(
    `/api/libraries/${encodeURIComponent(activeSyncKey)}/daily-card?date=${encodeURIComponent(dateKey)}`,
    // A slow answer must not hold the card back for long; the local pick
    // stands in until the next sync asks again.
    typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(8000) } : {},
  );
  if (!response.ok) throw new Error(await getFetchErrorMessage(response));
  return parseCanonicalDailyCard(await response.json(), dateKey, libraryFingerprint(activeSyncKey));
};

/** One earlier version of a cloud library, as the history route lists it. */
export type LibraryVersion = {
  revision: number;
  updatedAt: string;
  sectionCount: number;
  deckCount: number;
  cardCount: number;
};

const isLibraryVersion = (value: unknown): value is LibraryVersion => {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.revision === "number" &&
    typeof entry.updatedAt === "string" &&
    typeof entry.sectionCount === "number" &&
    typeof entry.deckCount === "number" &&
    typeof entry.cardCount === "number"
  );
};

/** The earlier versions the server keeps for a library, newest first. */
export const fetchLibraryHistory = async (activeSyncKey: string): Promise<LibraryVersion[]> => {
  const response = await fetch(`/api/libraries/${encodeURIComponent(activeSyncKey)}/history`);
  if (!response.ok) throw new Error(await getFetchErrorMessage(response));
  const payload = (await response.json()) as { versions?: unknown };
  return Array.isArray(payload.versions) ? payload.versions.filter(isLibraryVersion) : [];
};

/** One earlier version's snapshot, unparsed. */
export const fetchLibraryVersion = async (activeSyncKey: string, revision: number) => {
  const response = await fetch(
    `/api/libraries/${encodeURIComponent(activeSyncKey)}/history/${revision}`,
  );
  if (!response.ok) throw new Error(await getFetchErrorMessage(response));
  return (await response.json()) as { snapshot?: unknown; updatedAt?: string; revision?: number };
};
