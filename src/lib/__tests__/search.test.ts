import { describe, expect, it } from "vitest";
import { DeckSection } from "../../data/deckBuilder";
import { MAX_SEARCH_RESULTS, highlightMatches, searchDeckCards, searchLibrary } from "../search";

const library: DeckSection[] = [
  {
    id: "emotions",
    title: "Emotions",
    description: "",
    decks: [
      {
        id: "feelings",
        title: "Feelings",
        subtitle: "Everyday moods",
        cards: [
          { id: "serene", term: "Serene", definition: "calm and untroubled" },
          { id: "wistful", term: "Wistful", definition: "a gentle, calm longing for the past" },
        ],
      },
    ],
  },
  {
    id: "weather",
    title: "Weather",
    description: "",
    decks: [
      {
        id: "calm-seas",
        title: "Calm seas",
        subtitle: "",
        cards: [{ id: "doldrums", term: "Doldrums", definition: "a windless stretch of ocean" }],
      },
    ],
  },
];

const labels = (query: string) =>
  searchLibrary(library, query).results.map((result) =>
    result.kind === "deck" ? `deck:${result.deck.id}` : `card:${result.card.id}`,
  );

describe("searchLibrary", () => {
  it("returns nothing for an empty query", () => {
    expect(searchLibrary(library, "   ")).toEqual({ results: [], total: 0 });
  });

  it("finds a card by its term, which deck-only search could not", () => {
    expect(labels("wistful")).toEqual(["card:wistful"]);
  });

  it("finds a card by its definition", () => {
    expect(labels("windless")).toEqual(["card:doldrums"]);
  });

  it("still finds decks by title, subtitle and topic name", () => {
    expect(labels("everyday")).toEqual(["deck:feelings"]);
    expect(labels("weather")).toEqual(["deck:calm-seas"]);
  });

  it("puts deck matches above card matches, and terms above definitions", () => {
    expect(labels("calm")).toEqual(["deck:calm-seas", "card:serene", "card:wistful"]);
  });

  it("ranks a term that starts with the query above one that merely contains it", () => {
    const sections: DeckSection[] = [
      {
        id: "s",
        title: "S",
        description: "",
        decks: [
          {
            id: "d",
            title: "D",
            subtitle: "",
            cards: [
              { id: "unrest", term: "Unrest", definition: "x" },
              { id: "rest", term: "Rest", definition: "x" },
            ],
          },
        ],
      },
    ];
    expect(
      searchLibrary(sections, "rest").results.map((r) =>
        r.kind === "card" ? r.card.id : r.deck.id,
      ),
    ).toEqual(["rest", "unrest"]);
  });

  it("is case insensitive", () => {
    expect(labels("SERENE")).toEqual(["card:serene"]);
  });

  it("says which field a card matched on", () => {
    const [byTerm] = searchLibrary(library, "serene").results;
    expect(byTerm).toMatchObject({ kind: "card", matchedIn: "term" });

    const [byDefinition] = searchLibrary(library, "windless").results;
    expect(byDefinition).toMatchObject({ kind: "card", matchedIn: "definition" });
  });

  it("caps the results but still reports the full match count", () => {
    const many: DeckSection[] = [
      {
        id: "s",
        title: "S",
        description: "",
        decks: [
          {
            id: "d",
            title: "D",
            subtitle: "",
            cards: Array.from({ length: MAX_SEARCH_RESULTS + 10 }, (_, index) => ({
              id: `c${index}`,
              term: `match ${index}`,
              definition: "x",
            })),
          },
        ],
      },
    ];

    const { results, total } = searchLibrary(many, "match");
    expect(results).toHaveLength(MAX_SEARCH_RESULTS);
    expect(total).toBe(MAX_SEARCH_RESULTS + 10);
  });

  it("carries the deck and topic a card was found in", () => {
    const [result] = searchLibrary(library, "doldrums").results;
    expect(result).toMatchObject({
      kind: "card",
      deck: { id: "calm-seas" },
      section: { id: "weather" },
    });
  });
});

describe("searchDeckCards", () => {
  const cards = [
    { id: "a", term: "Pride and Prejudice", definition: "an 1813 novel by Jane Austen" },
    { id: "b", term: "Wuthering Heights", definition: "an 1847 novel by Emily Brontë" },
    { id: "c", term: "Emma", definition: "a novel by Jane Austen about matchmaking" },
  ];

  it("returns every card in deck order for an empty query", () => {
    expect(searchDeckCards(cards, "  ").map((r) => r.index)).toEqual([0, 1, 2]);
  });

  it("finds an author in the definitions and keeps each card's deck position", () => {
    expect(searchDeckCards(cards, "austen")).toEqual([
      { card: cards[0], index: 0 },
      { card: cards[2], index: 2 },
    ]);
  });

  it("needs every word, across term and definition, in any order", () => {
    expect(searchDeckCards(cards, "austen emma").map((r) => r.card.id)).toEqual(["c"]);
  });

  it("ignores case and accents", () => {
    expect(searchDeckCards(cards, "BRONTE").map((r) => r.card.id)).toEqual(["b"]);
  });
});

describe("highlightMatches", () => {
  it("marks each match in the original text", () => {
    expect(highlightMatches("Jane Austen and Austen's Emma", "austen")).toEqual([
      { text: "Jane ", match: false },
      { text: "Austen", match: true },
      { text: " and ", match: false },
      { text: "Austen", match: true },
      { text: "'s Emma", match: false },
    ]);
  });

  it("maps an accent-free query back onto accented letters", () => {
    expect(highlightMatches("by Emily Brontë.", "bronte")).toEqual([
      { text: "by Emily ", match: false },
      { text: "Brontë", match: true },
      { text: ".", match: false },
    ]);
  });

  it("merges overlapping words and leaves text alone without a query", () => {
    expect(highlightMatches("novel", "nov vel")).toEqual([{ text: "novel", match: true }]);
    expect(highlightMatches("novel", "")).toEqual([{ text: "novel", match: false }]);
  });
});
