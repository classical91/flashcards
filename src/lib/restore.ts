import { DeckSection } from "../data/deckBuilder";
import { LibraryState, mergeLibraryState } from "./merge";
import {
  Tombstones,
  cardTombstoneKey,
  collectEntityIds,
  forgetDeletions,
  mergeTombstones,
} from "./tombstones";

/**
 * Replaces this device's topics, decks and cards with an earlier version of
 * the library, in a form that every other device will follow.
 *
 * Sync merges, so simply loading the old content would not stick: another
 * device still holding today's decks would merge them straight back in, and
 * its newer edits would beat the restored ones. So the restore is written as
 * ordinary changes made now:
 *
 * - Everything in the restored version is stamped `now`, so it beats any
 *   edit or deletion made before the restore, on any device.
 * - Everything here that the restored version doesn't have gets a deletion
 *   record stamped `now`, so other devices drop it too. Deleting a topic or
 *   deck covers what is inside it, as it does for a normal delete.
 *
 * Study progress is not rolled back: progress from both versions is merged,
 * so restoring a library never loses reviews. Synced preferences stay as they
 * are here.
 */
/** The server's cap on each kind of deletion record (contentLimits.tombstoneEntries). */
export const MAX_TOMBSTONES_PER_KIND = 10000;

export class RestoreTooLargeError extends Error {}

export const replaceLibraryContent = (
  current: LibraryState,
  restored: Pick<LibraryState, "librarySections" | "deckProgress" | "tombstones">,
  now = Date.now(),
): LibraryState => {
  const librarySections: DeckSection[] = restored.librarySections.map((section) => ({
    ...section,
    updatedAt: now,
    decks: section.decks.map((deck) => ({
      ...deck,
      updatedAt: now,
      cards: deck.cards.map((card) => ({ ...card, updatedAt: now })),
    })),
  }));

  const keep = collectEntityIds(librarySections);
  const keptSections = new Set(keep.sections);
  const keptDecks = new Set(keep.decks);
  const keptCards = new Set(keep.cards);

  const merged = forgetDeletions(mergeTombstones(current.tombstones, restored.tombstones), keep);
  // Built in place: copying a map per deletion would be quadratic, and a
  // restore can remove thousands of cards.
  const tombstones: Tombstones = {
    sections: { ...merged.sections },
    decks: { ...merged.decks },
    cards: { ...merged.cards },
  };

  current.librarySections.forEach((section) => {
    if (!keptSections.has(section.id)) tombstones.sections[section.id] = now;
    section.decks.forEach((deck) => {
      if (!keptDecks.has(deck.id)) {
        tombstones.decks[deck.id] = now;
        return;
      }
      deck.cards.forEach((card) => {
        const key = cardTombstoneKey(deck.id, card.id);
        if (!keptCards.has(key)) tombstones.cards[key] = now;
      });
    });
  });

  // A save past the server's limit would be refused, leaving every device
  // stuck; refuse the restore instead, before anything changes.
  if (
    Object.keys(tombstones.sections).length > MAX_TOMBSTONES_PER_KIND ||
    Object.keys(tombstones.decks).length > MAX_TOMBSTONES_PER_KIND ||
    Object.keys(tombstones.cards).length > MAX_TOMBSTONES_PER_KIND
  ) {
    throw new RestoreTooLargeError(
      "This version differs from the current library by too many cards to restore in one step. " +
        "Download a backup of this version instead.",
    );
  }

  // Progress is merged with the same rules as sync, against the restored
  // sections so progress for decks only the restored version has is kept.
  const base = { ...current, librarySections, tombstones };
  const { deckProgress } = mergeLibraryState(base, {
    ...base,
    deckProgress: restored.deckProgress,
  });

  return {
    librarySections,
    deckProgress,
    tombstones,
    preferences: current.preferences,
  };
};
