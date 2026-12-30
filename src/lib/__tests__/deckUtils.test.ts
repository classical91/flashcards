import { describe, expect, it } from "vitest";
import {
  applyStudyOrder,
  carryMovedCardProgress,
  moveCardsBetweenDecks,
  moveDeckToSection,
  remapProgressCardIds,
  createDeckProgress,
  getDeckUpdatedAt,
  resetCardsProgress,
  resetDeckProgress,
  shuffleCards,
  sortDecks,
  sortDecksByLastViewed,
  sortSections,
  toggleStarredCard,
} from "../deckUtils";
import { emptyTombstones, latestCardDeletions, recordCardDeletion } from "../tombstones";

const decks = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

const ids = (list: { id: string }[]) => list.map((deck) => deck.id);

describe("getDeckUpdatedAt", () => {
  const card = (id: string, updatedAt?: number) => ({ id, term: id, definition: id, updatedAt });
  const deck = { id: "d", title: "D", subtitle: "", cards: [card("a"), card("b", 200)] };

  it("takes the latest of the deck, its cards and its deletions", () => {
    expect(getDeckUpdatedAt({ ...deck, updatedAt: 100 })).toBe(200);
    expect(getDeckUpdatedAt({ ...deck, updatedAt: 300 })).toBe(300);
    let tombstones = recordCardDeletion(emptyTombstones(), "d", "x", 500);
    tombstones = recordCardDeletion(tombstones, "d", "y", 400);
    tombstones = recordCardDeletion(tombstones, "other", "z", 900);
    expect(getDeckUpdatedAt(deck, latestCardDeletions(tombstones).d)).toBe(500);
  });

  it("is undefined when nothing was ever edited", () => {
    expect(getDeckUpdatedAt({ ...deck, cards: [card("a")] })).toBeUndefined();
  });
});

describe("sortDecks", () => {
  const titled = [
    { id: "a", title: "napoleon Hill" },
    { id: "b", title: "Bob Proctor" },
    { id: "c", title: "Ernest Holmes" },
    { id: "d", title: "Deck 10" },
    { id: "e", title: "Deck 2" },
  ];

  it("keeps list order for oldest and reverses it for newest", () => {
    expect(ids(sortDecks(titled, "oldest", {}))).toEqual(["a", "b", "c", "d", "e"]);
    expect(ids(sortDecks(titled, "newest", {}))).toEqual(["e", "d", "c", "b", "a"]);
  });

  it("sorts by title ignoring case and comparing numbers by value", () => {
    expect(ids(sortDecks(titled, "title", {}))).toEqual(["b", "e", "d", "c", "a"]);
  });

  it("orders by last studied in studied mode", () => {
    expect(ids(sortDecks(titled, "studied", { c: 200, e: 100 }))).toEqual([
      "c",
      "e",
      "a",
      "b",
      "d",
    ]);
  });

  it("never mutates the deck list it was given", () => {
    const copy = [...titled];
    sortDecks(titled, "newest", {});
    sortDecks(titled, "title", {});
    expect(titled).toEqual(copy);
  });
});

describe("sortSections", () => {
  const topics = [
    { id: "gpt", title: "GPT" },
    { id: "wiki", title: "Wikipedia" },
    { id: "oxford", title: "oxford Dictionaries" },
    { id: "syn", title: "Synonyms" },
    { id: "a", title: "Topic 10" },
    { id: "b", title: "Topic 2" },
  ];

  it("keeps library order by default", () => {
    expect(ids(sortSections(topics, "default"))).toEqual([
      "gpt",
      "wiki",
      "oxford",
      "syn",
      "a",
      "b",
    ]);
  });

  it("sorts A–Z ignoring case and comparing numbers by value", () => {
    expect(ids(sortSections(topics, "title"))).toEqual(["gpt", "oxford", "syn", "b", "a", "wiki"]);
  });

  it("sorts Z–A as the reverse", () => {
    expect(ids(sortSections(topics, "title-desc"))).toEqual([
      "wiki",
      "a",
      "b",
      "syn",
      "oxford",
      "gpt",
    ]);
  });

  it("keeps list order for topics with the same name in either direction", () => {
    const twins = [
      { id: "x", title: "Art" },
      { id: "y", title: "art" },
    ];
    expect(ids(sortSections(twins, "title"))).toEqual(["x", "y"]);
    expect(ids(sortSections(twins, "title-desc"))).toEqual(["x", "y"]);
  });

  it("never mutates the topic list it was given", () => {
    const copy = [...topics];
    sortSections(topics, "default");
    sortSections(topics, "title");
    sortSections(topics, "title-desc");
    expect(topics).toEqual(copy);
  });
});

describe("sortDecksByLastViewed", () => {
  it("keeps the original order when nothing has been viewed", () => {
    expect(ids(sortDecksByLastViewed(decks, {}))).toEqual(["a", "b", "c", "d"]);
  });

  it("moves the most recently viewed deck to the top", () => {
    expect(ids(sortDecksByLastViewed(decks, { c: 100 }))).toEqual(["c", "a", "b", "d"]);
  });

  it("orders viewed decks most recent first and keeps unviewed decks after them", () => {
    const lastViewed = { b: 300, d: 100, a: 200 };
    expect(ids(sortDecksByLastViewed(decks, lastViewed))).toEqual(["b", "a", "d", "c"]);
  });

  it("re-opening a deck floats it above the previous top deck", () => {
    const lastViewed = { a: 100, b: 200 };
    expect(ids(sortDecksByLastViewed(decks, lastViewed))).toEqual(["b", "a", "c", "d"]);
    const afterReopeningA = { ...lastViewed, a: 300 };
    expect(ids(sortDecksByLastViewed(decks, afterReopeningA))).toEqual(["a", "b", "c", "d"]);
  });

  it("falls back to the original order for identical timestamps", () => {
    expect(ids(sortDecksByLastViewed(decks, { c: 100, a: 100 }))).toEqual(["a", "c", "b", "d"]);
  });

  it("ignores timestamps for decks that are not in the list", () => {
    expect(ids(sortDecksByLastViewed(decks, { gone: 999, d: 5 }))).toEqual(["d", "a", "b", "c"]);
  });

  it("does not mutate the deck list it was given", () => {
    const original = [...decks];
    sortDecksByLastViewed(decks, { d: 1 });
    expect(decks).toEqual(original);
  });
});

describe("applyStudyOrder", () => {
  const cards = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("returns the deck's own order when no session order is set", () => {
    expect(applyStudyOrder(cards, null)).toBe(cards);
  });

  it("reorders the cards to match the session order", () => {
    expect(ids(applyStudyOrder(cards, ["c", "a", "b"]))).toEqual(["c", "a", "b"]);
  });

  it("puts cards added since the shuffle at the end, in the deck's order", () => {
    const withNewCards = [...cards, { id: "d" }, { id: "e" }];
    expect(ids(applyStudyOrder(withNewCards, ["c", "a", "b"]))).toEqual(["c", "a", "b", "d", "e"]);
  });

  it("ignores ids for cards that have since been deleted", () => {
    expect(ids(applyStudyOrder(cards, ["gone", "c", "b", "a"]))).toEqual(["c", "b", "a"]);
  });

  it("does not mutate the deck's card list", () => {
    const original = [...cards];
    applyStudyOrder(cards, ["c", "b", "a"]);
    expect(cards).toEqual(original);
  });

  it("shuffling produces an order without changing the deck itself", () => {
    const deckCards = [...cards];
    const order = shuffleCards(deckCards).map((card) => card.id);
    expect(order.slice().sort()).toEqual(["a", "b", "c"]);
    expect(deckCards).toEqual(cards);
  });
});

describe("starred cards", () => {
  const starDeck = {
    id: "d1",
    title: "d1",
    subtitle: "",
    cards: [
      { id: "a", term: "a", definition: "a" },
      { id: "b", term: "b", definition: "b" },
    ],
  };

  it("stars and unstars a card, stamping each change", () => {
    const starred = toggleStarredCard(createDeckProgress(starDeck), "a", 100);
    expect(starred.starredIds).toEqual(["a"]);
    expect(starred.starredUpdatedAt).toEqual({ a: 100 });

    const unstarred = toggleStarredCard(starred, "a", 200);
    expect(unstarred.starredIds).toEqual([]);
    expect(unstarred.starredUpdatedAt).toEqual({ a: 200 });
  });

  it("keeps stars through a progress reset", () => {
    const starred = toggleStarredCard(createDeckProgress(starDeck), "b", 100);
    const reset = resetDeckProgress(starDeck, 500, starred);
    expect(reset.starredIds).toEqual(["b"]);
    expect(reset.starredUpdatedAt).toEqual({ b: 100 });
    expect(reset.resetAt).toBe(500);
  });
});

describe("resetCardsProgress", () => {
  it("clears only the given cards' marks and schedules", () => {
    const review = { due: 900, interval: 3, ease: 2.5, reps: 2, lapses: 0, lastReviewedAt: 100 };
    const progress = {
      currentCardId: "a",
      knownIds: ["a", "b"],
      isFlipped: false,
      studyMode: "all" as const,
      reviews: { a: review, b: review },
    };

    const reset = resetCardsProgress(progress, ["a"], 500);
    expect(reset.knownIds).toEqual(["b"]);
    expect(Object.keys(reset.reviews ?? {})).toEqual(["b"]);
    expect(reset.knownUpdatedAt).toEqual({ a: 500 });
    expect(reset.cardResetAt).toEqual({ a: 500 });
  });
});

describe("moveCardsBetweenDecks", () => {
  const card = (id: string, term = id) => ({ id, term, definition: `${term} def` });
  const sections = [
    {
      id: "s1",
      title: "One",
      description: "",
      decks: [
        { id: "a", title: "A", subtitle: "", cards: [card("x"), card("y"), card("z")] },
        { id: "b", title: "B", subtitle: "", cards: [card("y", "why")] },
      ],
    },
    {
      id: "s2",
      title: "Two",
      description: "",
      decks: [{ id: "c", title: "C", subtitle: "", cards: [card("w")] }],
    },
  ];

  it("moves cards to the end of the target deck, stamped, keeping free ids", () => {
    const { sections: next, idMap } = moveCardsBetweenDecks(sections, "a", "c", ["x", "z"], 50);
    expect(next[0].decks[0].cards.map((c) => c.id)).toEqual(["y"]);
    expect(next[1].decks[0].cards.map((c) => c.id)).toEqual(["w", "x", "z"]);
    expect(next[1].decks[0].cards[1].updatedAt).toBe(50);
    expect([...idMap]).toEqual([
      ["x", "x"],
      ["z", "z"],
    ]);
  });

  it("gives a fresh id when the target section already uses it", () => {
    const { sections: next, idMap } = moveCardsBetweenDecks(sections, "b", "a", ["y"]);
    expect(idMap.get("y")).toBe("why");
    expect(next[0].decks[0].cards.map((c) => c.id)).toEqual(["x", "y", "z", "why"]);
    expect(next[0].decks[1].cards).toEqual([]);
  });

  it("does nothing for the same deck or an unknown target", () => {
    expect(moveCardsBetweenDecks(sections, "a", "a", ["x"]).idMap.size).toBe(0);
    expect(moveCardsBetweenDecks(sections, "a", "nope", ["x"]).sections).toBe(sections);
  });
});

describe("carryMovedCardProgress", () => {
  it("carries known marks, stars and review schedules under the new ids", () => {
    const review = { due: 1, interval: 1, ease: 2.5, reps: 1, lapses: 0, lastReviewedAt: 1 };
    const from = {
      ...createDeckProgress({ id: "a", title: "A", subtitle: "", cards: [] }),
      knownIds: ["y"],
      starredIds: ["y"],
      reviews: { y: review },
    };
    const to = createDeckProgress({ id: "b", title: "B", subtitle: "", cards: [] });
    const next = carryMovedCardProgress(from, to, new Map([["y", "why"]]), 9);
    expect(next.knownIds).toEqual(["why"]);
    expect(next.knownUpdatedAt).toEqual({ why: 9 });
    expect(next.starredIds).toEqual(["why"]);
    expect(next.reviews).toEqual({ why: review });
  });
});

describe("moveDeckToSection", () => {
  const card = (id: string) => ({ id, term: `${id} term`, definition: "def" });
  const sections = [
    {
      id: "s1",
      title: "One",
      description: "",
      decks: [{ id: "a", title: "A", subtitle: "", cards: [card("x"), card("y")] }],
    },
    {
      id: "s2",
      title: "Two",
      description: "",
      decks: [{ id: "b", title: "B", subtitle: "", cards: [card("y")] }],
    },
  ];

  it("moves the deck to the end of the topic and renames clashing card ids", () => {
    const { sections: next, cardIdMap, moved } = moveDeckToSection(sections, "a", "s2", 70);
    expect(moved).toBe(true);
    expect(next[0].decks).toEqual([]);
    expect(next[1].decks.map((d) => d.id)).toEqual(["b", "a"]);
    expect(next[1].decks[1].updatedAt).toBe(70);
    expect([...cardIdMap]).toEqual([["y", "y-term"]]);
    expect(next[1].decks[1].cards.map((c) => c.id)).toEqual(["x", "y-term"]);
  });

  it("does nothing when the deck is already in that topic", () => {
    expect(moveDeckToSection(sections, "a", "s1").moved).toBe(false);
  });

  it("remaps the deck's progress to renamed card ids", () => {
    const progress = {
      ...createDeckProgress({ id: "a", title: "A", subtitle: "", cards: [] }),
      currentCardId: "y",
      knownIds: ["x", "y"],
      starredIds: ["y"],
    };
    const next = remapProgressCardIds(progress, new Map([["y", "y-term"]]));
    expect(next.currentCardId).toBe("y-term");
    expect(next.knownIds).toEqual(["x", "y-term"]);
    expect(next.starredIds).toEqual(["y-term"]);
  });
});
