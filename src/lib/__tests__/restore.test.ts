import { describe, expect, it } from "vitest";
import { DeckSection } from "../../data/deckBuilder";
import { defaultPreferences } from "../../data/librarySnapshot";
import { LibraryState, mergeLibraryState } from "../merge";
import { RestoreTooLargeError, replaceLibraryContent } from "../restore";
import { emptyTombstones, recordDeckDeletion } from "../tombstones";

const card = (id: string, term = id, updatedAt = 1) => ({ id, term, definition: "", updatedAt });

const library = (sections: DeckSection[]): LibraryState => ({
  librarySections: sections,
  deckProgress: {},
  tombstones: emptyTombstones(),
  preferences: defaultPreferences(),
});

const outline = (state: LibraryState) =>
  state.librarySections.map((section) => ({
    section: section.id,
    decks: section.decks.map((deck) => ({
      deck: deck.id,
      cards: deck.cards.map((entry) => `${entry.id}:${entry.term}`),
    })),
  }));

// Yesterday's library: one topic, one deck, two cards.
const earlier = library([
  {
    id: "words",
    title: "Words",
    description: "",
    updatedAt: 1,
    decks: [
      {
        id: "adjectives",
        title: "Adjectives",
        subtitle: "",
        updatedAt: 1,
        cards: [card("happy"), card("sad")],
      },
    ],
  },
]);

// Today's library after a bad save: a card edited, one deleted, a junk deck
// and a junk topic added.
const today = library([
  {
    id: "words",
    title: "Words",
    description: "",
    updatedAt: 50,
    decks: [
      {
        id: "adjectives",
        title: "Adjectives",
        subtitle: "",
        updatedAt: 50,
        cards: [card("happy", "GARBAGE", 50), card("junk-card", "junk", 50)],
      },
      { id: "junk-deck", title: "Junk", subtitle: "", updatedAt: 50, cards: [card("x", "x", 50)] },
    ],
  },
  { id: "junk-topic", title: "Junk", description: "", updatedAt: 50, decks: [] },
]);

describe("replaceLibraryContent (FC-005)", () => {
  it("makes this device hold exactly the restored content", () => {
    const restored = replaceLibraryContent(today, earlier, 100);
    expect(outline(restored)).toEqual(outline(earlier));
  });

  it("wins when another device that still has today's library syncs", () => {
    const restored = replaceLibraryContent(today, earlier, 100);

    // Either side of the merge, the other device converges on the restore.
    expect(outline(mergeLibraryState(today, restored, 100))).toEqual(outline(earlier));
    expect(outline(mergeLibraryState(restored, today, 100))).toEqual(outline(earlier));
  });

  it("brings back content that had been deleted since", () => {
    const deletedSince = {
      ...library([]),
      tombstones: recordDeckDeletion(emptyTombstones(), "adjectives", 60),
    };
    const restored = replaceLibraryContent(deletedSince, earlier, 100);

    expect(restored.tombstones.decks.adjectives).toBeUndefined();
    expect(outline(mergeLibraryState(deletedSince, restored, 100))).toEqual(outline(earlier));
  });

  it("still lets edits made after the restore win", () => {
    const restored = replaceLibraryContent(today, earlier, 100);
    const editedLater = {
      ...restored,
      librarySections: restored.librarySections.map((section) => ({
        ...section,
        decks: section.decks.map((deck) => ({
          ...deck,
          cards: deck.cards.map((entry) =>
            entry.id === "sad" ? { ...entry, term: "blue", updatedAt: 200 } : entry,
          ),
        })),
      })),
    };
    const merged = mergeLibraryState(restored, editedLater, 200);
    expect(outline(merged)[0].decks[0].cards).toContain("sad:blue");
  });

  it("keeps study progress from both versions", () => {
    const progress = (knownIds: string[]): LibraryState["deckProgress"] => ({
      adjectives: {
        currentCardId: "happy",
        knownIds,
        isFlipped: false,
        studyMode: "all",
      },
    });
    const restored = replaceLibraryContent(
      { ...today, deckProgress: progress(["happy"]) },
      { ...earlier, deckProgress: progress(["sad"]) },
      100,
    );
    expect(restored.deckProgress.adjectives.knownIds).toEqual(
      expect.arrayContaining(["happy", "sad"]),
    );
  });
});

describe("replaceLibraryContent limits", () => {
  it("refuses a restore whose deletion records the server would reject", () => {
    const huge = library([
      {
        id: "words",
        title: "Words",
        description: "",
        decks: [
          {
            id: "adjectives",
            title: "Adjectives",
            subtitle: "",
            cards: Array.from({ length: 10001 }, (_, index) => card(`c${index}`)),
          },
        ],
      },
    ]);
    const emptied = library([
      {
        ...earlier.librarySections[0],
        decks: [{ ...earlier.librarySections[0].decks[0], cards: [] }],
      },
    ]);
    expect(() => replaceLibraryContent(huge, emptied, 100)).toThrow(RestoreTooLargeError);
  });
});
