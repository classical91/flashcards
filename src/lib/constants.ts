export const LIBRARY_STORAGE_KEY = "flashcards.library.v2";
export const PROGRESS_STORAGE_KEY = "flashcards.progress.v2";
export const SELECTED_DECK_STORAGE_KEY = "flashcards.selectedDeck.v2";
export const SYNC_KEY_STORAGE_KEY = "flashcards.syncKey.v1";
export const PINNED_DECKS_STORAGE_KEY = "flashcards.pinnedDecks.v1";
export const RECENT_DECKS_STORAGE_KEY = "flashcards.recentDecks.v2";
export const DECK_LAST_VIEWED_STORAGE_KEY = "flashcards.deckLastViewed.v1";
export const THEME_STORAGE_KEY = "flashcards.theme.v1";
export const ACCENT_STORAGE_KEY = "flashcards.accent.v1";
export const DAILY_CARD_STORAGE_KEY = "flashcards.dailyCard.v1";
export const DECK_SORT_STORAGE_KEY = "flashcards.deckSort.v1";
export const SECTION_SORT_STORAGE_KEY = "flashcards.sectionSort.v1";
export const CARD_LIST_LAYOUT_STORAGE_KEY = "flashcards.cardListLayout.v1";
export const MAX_RECENT_DECKS = 6;

export const syncKeyPattern = /^[A-Za-z0-9_-]{8,120}$/;
// Mirrors the server's shareIdPattern so a malformed link fails in the UI
// rather than as a 400 from the API.
export const shareIdPattern = /^[A-Za-z0-9_-]{10,120}$/;

export const ACCENT_COLORS = ["blue", "purple", "green", "red", "amber"] as const;

export type Theme = "light" | "dark";
export type AccentColor = (typeof ACCENT_COLORS)[number];

/** How View all lays out each card: word over definition, or the two side by side. */
export const CARD_LIST_LAYOUTS = ["stacked", "side"] as const;
export type CardListLayout = (typeof CARD_LIST_LAYOUTS)[number];
export const TOMBSTONES_STORAGE_KEY = "flashcards.tombstones.v1";
export const PREFERENCES_UPDATED_AT_STORAGE_KEY = "flashcards.preferencesUpdatedAt.v1";
/** Share links this device created, with the tokens that revoke them. Not synced. */
export const SHARED_LINKS_STORAGE_KEY = "flashcards.sharedLinks.v1";
