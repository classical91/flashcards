import { Deck, DeckSection, Flashcard, createUniqueId } from "../data/deckBuilder";
import { DeckProgress } from "../data/librarySnapshot";
import { DeckLastViewed } from "./types";

export const shuffleCards = <T>(cards: T[]): T[] => {
  const copy = [...cards];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
  }
  return copy;
};

/**
 * Reorders a deck's cards for the current study session.
 *
 * Shuffling used to rewrite `deck.cards` in the saved library, which made a
 * throwaway reordering permanent and pushed it to every other device. The
 * order now lives only in session state and is applied here instead. Cards
 * added since the shuffle aren't in `order`, so they keep the deck's own
 * order at the end rather than jumping to the front.
 */
export const applyStudyOrder = <T extends { id: string }>(cards: T[], order: string[] | null) => {
  if (!order) return cards;
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...cards].sort(
    (a, b) =>
      (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  );
};

export const cloneSections = (sections: DeckSection[]) =>
  sections.map((section) => ({
    ...section,
    decks: section.decks.map((deck) => ({
      ...deck,
      cards: deck.cards.map((card) => ({ ...card })),
    })),
  }));

export const flattenDecks = (sections: DeckSection[]) => sections.flatMap((s) => s.decks);

/**
 * Orders decks most-recently-opened first so a deck you just studied jumps to
 * the top of its topic. Decks that have never been opened keep their original
 * order and stay below the ones that have.
 */
export const sortDecksByLastViewed = <T extends { id: string }>(
  decks: T[],
  lastViewed: DeckLastViewed,
): T[] =>
  decks
    .map((deck, index) => ({ deck, index, viewedAt: lastViewed[deck.id] }))
    .sort((a, b) => {
      if (a.viewedAt === undefined && b.viewedAt === undefined) return a.index - b.index;
      if (a.viewedAt === undefined) return 1;
      if (b.viewedAt === undefined) return -1;
      if (a.viewedAt === b.viewedAt) return a.index - b.index;
      return b.viewedAt - a.viewedAt;
    })
    .map((entry) => entry.deck);

/**
 * Alphabetical by title, ignoring case and comparing numbers by value so
 * "Deck 2" comes before "Deck 10". Equal titles keep their list order.
 */
const sortByTitle = <T extends { title: string }>(items: T[], direction: 1 | -1): T[] =>
  items
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        direction *
          a.item.title.localeCompare(b.item.title, undefined, {
            sensitivity: "base",
            numeric: true,
          }) || a.index - b.index,
    )
    .map((entry) => entry.item);

export const DECK_SORT_MODES = ["studied", "newest", "oldest", "title"] as const;
export type DeckSortMode = (typeof DECK_SORT_MODES)[number];

/**
 * Orders a topic's decks for its list. Decks carry no creation stamp, but a
 * new or imported deck is always appended to its topic, so list order is
 * creation order: "oldest" keeps it and "newest" reverses it.
 */
export const sortDecks = <T extends { id: string; title: string }>(
  decks: T[],
  mode: DeckSortMode,
  lastViewed: DeckLastViewed,
): T[] => {
  if (mode === "studied") return sortDecksByLastViewed(decks, lastViewed);
  if (mode === "oldest") return [...decks];
  if (mode === "newest") return [...decks].reverse();
  return sortByTitle(decks, 1);
};

export const SECTION_SORT_MODES = ["default", "title", "title-desc"] as const;
export type SectionSortMode = (typeof SECTION_SORT_MODES)[number];

/** Orders the home page's topics; "default" keeps the library's own order. */
export const sortSections = <T extends { title: string }>(
  sections: T[],
  mode: SectionSortMode,
): T[] => {
  if (mode === "default") return [...sections];
  return sortByTitle(sections, mode === "title" ? 1 : -1);
};

export const findDeckById = (sections: DeckSection[], deckId: string) =>
  flattenDecks(sections).find((deck) => deck.id === deckId) ?? null;

export const findSectionForDeck = (sections: DeckSection[], deckId: string) =>
  sections.find((section) => section.decks.some((deck) => deck.id === deckId)) ??
  sections[0] ??
  null;

/**
 * Cards in a deck answered correctly in Review and not forgotten since — what
 * the deck lists show as progress.
 */
export const countLearnedCards = (deck: Deck, progress: DeckProgress | undefined) =>
  deck.cards.filter((card) => (progress?.reviews?.[card.id]?.reps ?? 0) > 0).length;

export const createDeckProgress = (deck: Deck): DeckProgress => ({
  currentCardId: deck.cards[0]?.id ?? "",
  knownIds: [],
  isFlipped: false,
  studyMode: "all",
  reviews: {},
});

/**
 * Clears a deck's progress without allowing older cloud state to reappear.
 *
 * A reset must stamp every live card, including cards this device has never
 * seen marked as known. Otherwise a remote-only mark has the sole per-card
 * timestamp and wins the next merge.
 */
export const resetDeckProgress = (
  deck: Deck,
  now = Date.now(),
  previous?: DeckProgress,
): DeckProgress => ({
  ...createDeckProgress(deck),
  knownUpdatedAt: Object.fromEntries(deck.cards.map((card) => [card.id, now])),
  resetAt: now,
  // Stars are the user's own picks, not study progress, so a reset keeps them.
  ...(previous?.starredIds || previous?.starredUpdatedAt
    ? { starredIds: previous.starredIds ?? [], starredUpdatedAt: previous.starredUpdatedAt ?? {} }
    : {}),
});

export const buildProgressState = (sections: DeckSection[]) =>
  Object.fromEntries(
    flattenDecks(sections).map((deck) => [deck.id, createDeckProgress(deck)]),
  ) as Record<string, DeckProgress>;

export const updateDeckInSections = (
  sections: DeckSection[],
  deckId: string,
  updater: (deck: Deck) => Deck,
) =>
  sections.map((section) => ({
    ...section,
    decks: section.decks.map((deck) => (deck.id === deckId ? updater(deck) : deck)),
  }));

/**
 * Stamps an entity as edited now. Every library mutation goes through one of
 * these so the cloud merge can order two devices' edits to the same id; an
 * unstamped entity is treated as older than anything stamped.
 */
export const touchCard = (card: Flashcard, now = Date.now()): Flashcard => ({
  ...card,
  updatedAt: now,
});

export const touchDeck = (deck: Deck, now = Date.now()): Deck => ({ ...deck, updatedAt: now });

/**
 * When a deck's content last changed: its own stamp, its newest card's, or the
 * last time a card left it (see latestCardDeletions), whichever is latest.
 *
 * Derived rather than stored, because card edits must not stamp the deck: the
 * merge would then let them beat a rename made on another device. Undefined
 * for a deck that has never been edited, such as an untouched starter deck.
 */
export const getDeckUpdatedAt = (deck: Deck, lastCardDeletedAt = 0): number | undefined =>
  deck.cards.reduce(
    (latest, card) => Math.max(latest, card.updatedAt ?? 0),
    Math.max(deck.updatedAt ?? 0, lastCardDeletedAt),
  ) || undefined;

export const touchSection = (section: DeckSection, now = Date.now()): DeckSection => ({
  ...section,
  updatedAt: now,
});

/**
 * Stamps a progress change.
 *
 * `updatedAt` covers the whole object and is only still written for clients
 * that predate per-field merging and settle progress by comparing it. This
 * codebase merges known marks and review schedules per card instead, and
 * `positionUpdatedAt` covers just where you are in the deck — set it when the
 * user actually moved or changed study mode, not when they flipped a card.
 */
export const touchProgress = (
  progress: DeckProgress,
  { position = false, now = Date.now() }: { position?: boolean; now?: number } = {},
): DeckProgress => ({
  ...progress,
  updatedAt: now,
  ...(position ? { positionUpdatedAt: now } : {}),
});

/** Records that a card's known state changed now, so the change can be merged. */
export const touchKnownCard = (
  progress: DeckProgress,
  cardId: string,
  now = Date.now(),
): DeckProgress => ({
  ...progress,
  knownUpdatedAt: { ...(progress.knownUpdatedAt ?? {}), [cardId]: now },
});

/** Stars or unstars a card, stamping the change so it merges per card. */
export const toggleStarredCard = (
  progress: DeckProgress,
  cardId: string,
  now = Date.now(),
): DeckProgress => {
  const starred = progress.starredIds ?? [];
  return {
    ...progress,
    starredIds: starred.includes(cardId)
      ? starred.filter((id) => id !== cardId)
      : [...starred, cardId],
    starredUpdatedAt: { ...(progress.starredUpdatedAt ?? {}), [cardId]: now },
  };
};

/**
 * Resets the progress of some cards only (the starred ones), leaving the rest
 * of the deck alone. Known marks are stamped and review schedules carry a
 * per-card reset time, so other devices can't merge the old progress back.
 */
export const resetCardsProgress = (
  progress: DeckProgress,
  cardIds: string[],
  now = Date.now(),
): DeckProgress => {
  const ids = new Set(cardIds);
  const stamps = Object.fromEntries(cardIds.map((id) => [id, now]));
  return {
    ...progress,
    knownIds: progress.knownIds.filter((id) => !ids.has(id)),
    knownUpdatedAt: { ...(progress.knownUpdatedAt ?? {}), ...stamps },
    reviews: Object.fromEntries(
      Object.entries(progress.reviews ?? {}).filter(([id]) => !ids.has(id)),
    ),
    cardResetAt: { ...(progress.cardResetAt ?? {}), ...stamps },
  };
};

/**
 * Moves cards from one deck to another, appended to the end of the target and
 * stamped as edited now so the cloud merge takes the move.
 *
 * Card ids only have to be unique within a section, so a moved card keeps its
 * id unless the target section already uses it; then it gets a fresh one.
 * Returns the new sections and the old id -> new id of every card moved, so
 * the caller can carry progress across and record the source-side deletes.
 */
export const moveCardsBetweenDecks = (
  sections: DeckSection[],
  fromDeckId: string,
  toDeckId: string,
  cardIds: Iterable<string>,
  now = Date.now(),
) => {
  const idMap = new Map<string, string>();
  const fromDeck = findDeckById(sections, fromDeckId);
  const toSection = sections.find((section) => section.decks.some((deck) => deck.id === toDeckId));
  if (!fromDeck || !toSection || fromDeckId === toDeckId) return { sections, idMap };

  const wanted = new Set(cardIds);
  const moving = fromDeck.cards.filter((card) => wanted.has(card.id));
  if (!moving.length) return { sections, idMap };

  const usedIds = new Set(
    toSection.decks.flatMap((deck) =>
      deck.cards
        // Cards leaving this same section free their ids.
        .filter((card) => !(deck.id === fromDeckId && wanted.has(card.id)))
        .map((card) => card.id),
    ),
  );
  const movedCards = moving.map((card) => {
    const id = usedIds.has(card.id) ? createUniqueId(card.term, usedIds) : card.id;
    usedIds.add(id);
    idMap.set(card.id, id);
    return touchCard({ ...card, id }, now);
  });

  const nextSections = sections.map((section) => ({
    ...section,
    decks: section.decks.map((deck) => {
      if (deck.id === fromDeckId) {
        return { ...deck, cards: deck.cards.filter((card) => !wanted.has(card.id)) };
      }
      if (deck.id === toDeckId) return { ...deck, cards: [...deck.cards, ...movedCards] };
      return deck;
    }),
  }));
  return { sections: nextSections, idMap };
};

/**
 * Carries known marks, stars and review schedules of moved cards into the
 * target deck's progress under their (possibly new) ids, stamped now so they
 * merge per card like any other change.
 */
export const carryMovedCardProgress = (
  fromProgress: DeckProgress | undefined,
  toProgress: DeckProgress,
  idMap: Map<string, string>,
  now = Date.now(),
): DeckProgress => {
  if (!fromProgress || !idMap.size) return toProgress;
  let next: DeckProgress = { ...toProgress };
  const known = new Set(fromProgress.knownIds);
  const starred = new Set(fromProgress.starredIds ?? []);
  idMap.forEach((newId, oldId) => {
    if (known.has(oldId) && !next.knownIds.includes(newId)) {
      next = touchKnownCard({ ...next, knownIds: [...next.knownIds, newId] }, newId, now);
    }
    if (starred.has(oldId) && !(next.starredIds ?? []).includes(newId)) {
      next = toggleStarredCard(next, newId, now);
    }
    const review = fromProgress.reviews?.[oldId];
    if (review) next = { ...next, reviews: { ...(next.reviews ?? {}), [newId]: review } };
  });
  return touchProgress(next, { now });
};

/**
 * Moves a whole deck to the end of another topic, stamped as edited now so
 * the cloud merge files it under the new topic.
 *
 * Card ids only have to be unique within a topic, so any card whose id the
 * new topic already uses is given a fresh one. Returns the old id -> new id of
 * each renamed card, so the deck's progress can follow and the old ids can be
 * tombstoned.
 */
export const moveDeckToSection = (
  sections: DeckSection[],
  deckId: string,
  toSectionId: string,
  now = Date.now(),
) => {
  const cardIdMap = new Map<string, string>();
  const deck = findDeckById(sections, deckId);
  const toSection = sections.find((section) => section.id === toSectionId);
  if (!deck || !toSection || toSection.decks.some((d) => d.id === deckId)) {
    return { sections, cardIdMap, moved: false };
  }

  const usedIds = new Set(toSection.decks.flatMap((d) => d.cards.map((card) => card.id)));
  const cards = deck.cards.map((card) => {
    if (!usedIds.has(card.id)) {
      usedIds.add(card.id);
      return card;
    }
    const id = createUniqueId(card.term, usedIds);
    usedIds.add(id);
    cardIdMap.set(card.id, id);
    return touchCard({ ...card, id }, now);
  });
  const moved = touchDeck({ ...deck, cards }, now);

  const nextSections = sections.map((section) => {
    if (section.id === toSectionId) return { ...section, decks: [...section.decks, moved] };
    if (section.decks.some((d) => d.id === deckId)) {
      return { ...section, decks: section.decks.filter((d) => d.id !== deckId) };
    }
    return section;
  });
  return { sections: nextSections, cardIdMap, moved: true };
};

/** Rewrites one deck's progress for cards whose ids changed. */
export const remapProgressCardIds = (
  progress: DeckProgress,
  cardIdMap: Map<string, string>,
): DeckProgress => {
  if (!cardIdMap.size) return progress;
  const id = (cardId: string) => cardIdMap.get(cardId) ?? cardId;
  const keys = <V>(map: Record<string, V> | undefined) =>
    map && Object.fromEntries(Object.entries(map).map(([cardId, value]) => [id(cardId), value]));
  return {
    ...progress,
    currentCardId: id(progress.currentCardId),
    knownIds: progress.knownIds.map(id),
    ...(progress.knownUpdatedAt ? { knownUpdatedAt: keys(progress.knownUpdatedAt) } : {}),
    ...(progress.reviews ? { reviews: keys(progress.reviews) } : {}),
    ...(progress.starredIds ? { starredIds: progress.starredIds.map(id) } : {}),
    ...(progress.starredUpdatedAt ? { starredUpdatedAt: keys(progress.starredUpdatedAt) } : {}),
    ...(progress.cardResetAt ? { cardResetAt: keys(progress.cardResetAt) } : {}),
  };
};
