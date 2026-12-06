import { defaultDeckId, starterSections } from "../data/decks";
import { DeckSection, sanitizeDeckSections } from "../data/deckBuilder";
import { DeckProgress, parseLibrarySections } from "../data/librarySnapshot";
import { Tombstones, emptyTombstones, parseTombstones } from "./tombstones";
import { parseReviews } from "./srs";
import {
  ACCENT_COLORS,
  ACCENT_STORAGE_KEY,
  CARD_LIST_LAYOUTS,
  CARD_LIST_LAYOUT_STORAGE_KEY,
  CardListLayout,
  DAILY_CARD_STORAGE_KEY,
  DECK_LAST_VIEWED_STORAGE_KEY,
  DECK_SORT_STORAGE_KEY,
  LIBRARY_STORAGE_KEY,
  PINNED_DECKS_STORAGE_KEY,
  PROGRESS_STORAGE_KEY,
  RECENT_DECKS_STORAGE_KEY,
  SECTION_SORT_STORAGE_KEY,
  SELECTED_DECK_STORAGE_KEY,
  PREFERENCES_UPDATED_AT_STORAGE_KEY,
  SYNC_KEY_STORAGE_KEY,
  THEME_STORAGE_KEY,
  TOMBSTONES_STORAGE_KEY,
} from "./constants";
import {
  DECK_SORT_MODES,
  DeckSortMode,
  SECTION_SORT_MODES,
  SectionSortMode,
  buildProgressState,
  cloneSections,
} from "./deckUtils";
import { DailyCardRef, parseDailyCard } from "./dailyCard";
import { createSyncKey, isSyncKeyValid } from "./sync";
import { AccentColor, DeckLastViewed, RecentDeckEntry, Theme } from "./types";

/**
 * Writes to localStorage while swallowing quota/security errors so the app
 * keeps working in private-mode browsers or when storage is full.
 */
export const safeSetItem = (key: string, value: string) => {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore quota exceeded / security errors — persistence is best-effort.
  }
};

export const safeRemoveItem = (key: string) => {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore security errors.
  }
};

export const loadTheme = (): Theme => {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {}
  return "light";
};

export const loadAccentColor = (): AccentColor => {
  try {
    const stored = window.localStorage.getItem(ACCENT_STORAGE_KEY);
    if ((ACCENT_COLORS as readonly string[]).includes(stored || "")) {
      return stored as AccentColor;
    }
  } catch {}
  return "blue";
};

/** How topic pages order their decks; a per-device view choice, so not synced. */
export const loadDeckSortMode = (): DeckSortMode => {
  try {
    const stored = window.localStorage.getItem(DECK_SORT_STORAGE_KEY);
    if ((DECK_SORT_MODES as readonly string[]).includes(stored || "")) {
      return stored as DeckSortMode;
    }
  } catch {}
  return "studied";
};

/** How the home page orders its topics; per-device like the deck sort. */
export const loadSectionSortMode = (): SectionSortMode => {
  try {
    const stored = window.localStorage.getItem(SECTION_SORT_STORAGE_KEY);
    if ((SECTION_SORT_MODES as readonly string[]).includes(stored || "")) {
      return stored as SectionSortMode;
    }
  } catch {}
  return "default";
};

/** View all's card layout; a per-device view choice like the sorts, so not synced. */
export const loadCardListLayout = (): CardListLayout => {
  try {
    const stored = window.localStorage.getItem(CARD_LIST_LAYOUT_STORAGE_KEY);
    if ((CARD_LIST_LAYOUTS as readonly string[]).includes(stored || "")) {
      return stored as CardListLayout;
    }
  } catch {}
  return "stacked";
};

// Cached for the current load cycle so the id repair from sanitizeDeckSections
// (see loadLibrarySections) can also be applied to progress/pins/recents/
// selection, which are loaded separately but key off the same deck/card ids.
let cachedSanitizeResult: ReturnType<typeof sanitizeDeckSections> | null = null;

const loadRawLibrarySections = (): DeckSection[] => {
  if (typeof window === "undefined") return cloneSections(starterSections);
  const saved = window.localStorage.getItem(LIBRARY_STORAGE_KEY);
  if (!saved) return cloneSections(starterSections);
  try {
    const parsed = parseLibrarySections(JSON.parse(saved));
    if (!parsed || parsed.length === 0) return cloneSections(starterSections);
    return parsed;
  } catch {
    return cloneSections(starterSections);
  }
};

export const loadLibrarySections = () => {
  cachedSanitizeResult = sanitizeDeckSections(loadRawLibrarySections());
  return cachedSanitizeResult.sections;
};

export const loadProgressState = (sections: DeckSection[]) => {
  const { deckIdMap, cardIdMap } = cachedSanitizeResult ?? sanitizeDeckSections(sections);
  if (typeof window === "undefined") return buildProgressState(sections);
  const saved = window.localStorage.getItem(PROGRESS_STORAGE_KEY);
  if (!saved) return buildProgressState(sections);
  try {
    const parsed = JSON.parse(saved) as Record<string, DeckProgress>;
    if (!parsed || typeof parsed !== "object") return buildProgressState(sections);
    return Object.fromEntries(
      Object.entries(parsed).map(([deckId, progress]) => [
        deckIdMap.get(deckId) ?? deckId,
        {
          ...progress,
          currentCardId: cardIdMap.get(progress.currentCardId) ?? progress.currentCardId,
          knownIds: progress.knownIds.map((id) => cardIdMap.get(id) ?? id),
          ...(progress.starredIds
            ? { starredIds: progress.starredIds.map((id) => cardIdMap.get(id) ?? id) }
            : {}),
          reviews: Object.fromEntries(
            Object.entries(parseReviews(progress.reviews)).map(([cardId, state]) => [
              cardIdMap.get(cardId) ?? cardId,
              state,
            ]),
          ),
        },
      ]),
    );
  } catch {
    return buildProgressState(sections);
  }
};

export const loadSelectedDeckId = () => {
  if (typeof window === "undefined") return defaultDeckId;
  const saved = window.localStorage.getItem(SELECTED_DECK_STORAGE_KEY) ?? defaultDeckId;
  return cachedSanitizeResult?.deckIdMap.get(saved) ?? saved;
};

/**
 * The sync key this device uses: the one saved in this browser, or a freshly
 * generated one.
 *
 * There is deliberately no build-time key. Anything Vite reads from
 * `import.meta.env` is written into the public JavaScript bundle, so a key
 * configured at build time would be readable — and the library behind it
 * writable — by every visitor. Devices join a shared library by entering its
 * key in the Sync panel instead.
 */
export const loadSyncKey = (
  storage: Pick<Storage, "getItem" | "setItem"> | null = typeof window === "undefined"
    ? null
    : window.localStorage,
) => {
  let saved = "";
  try {
    saved = storage?.getItem(SYNC_KEY_STORAGE_KEY) ?? "";
  } catch {
    // Storage blocked (private mode, disabled cookies): fall through and mint
    // a key for this session rather than failing to start.
  }

  if (isSyncKeyValid(saved)) {
    return saved.trim();
  }

  const generated = createSyncKey();
  try {
    storage?.setItem(SYNC_KEY_STORAGE_KEY, generated);
  } catch {
    // Same as above; the key still works for this session.
  }
  return generated;
};

export const loadPinnedDeckIds = (): string[] => {
  if (typeof window === "undefined") return [];
  try {
    const saved = window.localStorage.getItem(PINNED_DECKS_STORAGE_KEY);
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed)) return [];
    const deckIdMap = cachedSanitizeResult?.deckIdMap;
    return deckIdMap ? parsed.map((id) => deckIdMap.get(id) ?? id) : parsed;
  } catch {
    return [];
  }
};

export const loadRecentDeckIds = (): RecentDeckEntry[] => {
  if (typeof window === "undefined") return [];
  try {
    const saved = window.localStorage.getItem(RECENT_DECKS_STORAGE_KEY);
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed)) return [];
    const deckIdMap = cachedSanitizeResult?.deckIdMap;
    return deckIdMap
      ? parsed.map((entry) => ({ ...entry, id: deckIdMap.get(entry.id) ?? entry.id }))
      : parsed;
  } catch {
    return [];
  }
};

export const loadDeckLastViewed = (): DeckLastViewed => {
  if (typeof window === "undefined") return {};
  try {
    const saved = window.localStorage.getItem(DECK_LAST_VIEWED_STORAGE_KEY);
    if (!saved) return {};
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const deckIdMap = cachedSanitizeResult?.deckIdMap;
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === "number" && Number.isFinite(entry[1]),
    );
    return Object.fromEntries(
      entries.map(([deckId, viewedAt]) => [deckIdMap?.get(deckId) ?? deckId, viewedAt]),
    );
  } catch {
    return {};
  }
};

export const loadDailyCard = (): DailyCardRef | null => {
  if (typeof window === "undefined") return null;
  try {
    const saved = window.localStorage.getItem(DAILY_CARD_STORAGE_KEY);
    if (!saved) return null;
    const parsed = parseDailyCard(JSON.parse(saved));
    if (!parsed) return null;
    // Same id repair as the other loaders, so a saved pick survives the
    // sanitize pass instead of silently pointing at a card that moved.
    return {
      ...parsed,
      deckId: cachedSanitizeResult?.deckIdMap.get(parsed.deckId) ?? parsed.deckId,
      cardId: cachedSanitizeResult?.cardIdMap.get(parsed.cardId) ?? parsed.cardId,
    };
  } catch {
    return null;
  }
};

export const loadTombstones = (): Tombstones => {
  if (typeof window === "undefined") return emptyTombstones();
  try {
    const saved = window.localStorage.getItem(TOMBSTONES_STORAGE_KEY);
    if (!saved) return emptyTombstones();
    return parseTombstones(JSON.parse(saved));
  } catch {
    return emptyTombstones();
  }
};

/**
 * When this device last changed a synced preference (pins, theme, accent).
 * Kept separate from the preference values so the merge can tell a device that
 * has never touched them from one that deliberately cleared them.
 */
export const loadPreferencesUpdatedAt = (): number => {
  if (typeof window === "undefined") return 0;
  try {
    const saved = Number(window.localStorage.getItem(PREFERENCES_UPDATED_AT_STORAGE_KEY));
    return Number.isFinite(saved) ? saved : 0;
  } catch {
    return 0;
  }
};
