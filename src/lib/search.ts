import { Deck, DeckSection, Flashcard } from "../data/deckBuilder";

export type SearchResult =
  | { kind: "deck"; section: DeckSection; deck: Deck }
  | {
      kind: "card";
      section: DeckSection;
      deck: Deck;
      card: Flashcard;
      matchedIn: "term" | "definition";
    };

/**
 * Enough to scroll through, few enough that a one-letter query in a library of
 * thousands of cards doesn't build a huge list nobody will read.
 */
export const MAX_SEARCH_RESULTS = 60;

// Lower sorts first: whole decks before individual cards, and a match at the
// start of a name before one buried in the middle of a definition.
const DECK_TITLE_PREFIX = 0;
const DECK_TITLE_MATCH = 1;
const DECK_CONTEXT_MATCH = 2;
const CARD_TERM_PREFIX = 3;
const CARD_TERM_MATCH = 4;
const CARD_DEFINITION_MATCH = 5;

const scoreDeck = (deck: Deck, section: DeckSection, query: string) => {
  const title = deck.title.toLowerCase();
  if (title.startsWith(query)) return DECK_TITLE_PREFIX;
  if (title.includes(query)) return DECK_TITLE_MATCH;
  if ((deck.subtitle ?? "").toLowerCase().includes(query)) return DECK_CONTEXT_MATCH;
  if (section.title.toLowerCase().includes(query)) return DECK_CONTEXT_MATCH;
  return null;
};

const scoreCard = (card: Flashcard, query: string) => {
  const term = card.term.toLowerCase();
  if (term.startsWith(query)) return CARD_TERM_PREFIX;
  if (term.includes(query)) return CARD_TERM_MATCH;
  if (card.definition.toLowerCase().includes(query)) return CARD_DEFINITION_MATCH;
  return null;
};

/**
 * Searches deck names and the cards themselves.
 *
 * Home search used to look only at deck titles, subtitles and topic names,
 * which is no help when you remember a word but not which deck you filed it
 * in. Card hits carry their card so the caller can open the deck at it.
 *
 * `total` counts every match, not just the ones returned, so the caller can
 * say how many were left out.
 */
export const searchLibrary = (sections: DeckSection[], rawQuery: string) => {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return { results: [] as SearchResult[], total: 0 };

  const scored: { score: number; result: SearchResult }[] = [];

  sections.forEach((section) => {
    section.decks.forEach((deck) => {
      const deckScore = scoreDeck(deck, section, query);
      if (deckScore !== null) {
        scored.push({ score: deckScore, result: { kind: "deck", section, deck } });
      }

      deck.cards.forEach((card) => {
        const cardScore = scoreCard(card, query);
        if (cardScore === null) return;
        scored.push({
          score: cardScore,
          result: {
            kind: "card",
            section,
            deck,
            card,
            matchedIn: cardScore === CARD_DEFINITION_MATCH ? "definition" : "term",
          },
        });
      });
    });
  });

  // Sort is stable, so equal scores keep library order.
  const results = scored
    .sort((a, b) => a.score - b.score)
    .slice(0, MAX_SEARCH_RESULTS)
    .map((entry) => entry.result);

  return { results, total: scored.length };
};

/**
 * Lower-cases and strips accents one character at a time, keeping a map back
 * to the original string so a match can be highlighted where it really is.
 * "Brontë" folds to "bronte", so typing the name without the diaeresis still
 * finds it.
 */
const foldWithMap = (text: string) => {
  let folded = "";
  const toOriginal: number[] = [];
  let index = 0;
  for (const char of text) {
    const plain = char.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    for (let i = 0; i < plain.length; i++) toOriginal.push(index);
    folded += plain;
    index += char.length;
  }
  toOriginal.push(index);
  return { folded, toOriginal };
};

export const foldText = (text: string) => foldWithMap(text).folded;

/** Splits a query into accent-free, lower-case words. */
export const queryWords = (rawQuery: string) => foldText(rawQuery).split(/\s+/).filter(Boolean);

/**
 * Filters one deck's cards for the View all search.
 *
 * Every word of the query must appear somewhere in the card, term or
 * definition, so "austen pride" finds a card whose term is "Pride and
 * Prejudice" and whose definition names Jane Austen. Cards keep the deck's own
 * order: the list numbers say where each one lives.
 */
export const searchDeckCards = (cards: Flashcard[], rawQuery: string) => {
  const words = queryWords(rawQuery);
  const rows = cards.map((card, index) => ({ card, index }));
  if (!words.length) return rows;
  return rows.filter(({ card }) => {
    const haystack = `${foldText(card.term)}\n${foldText(card.definition)}`;
    return words.every((word) => haystack.includes(word));
  });
};

export type TextSegment = { text: string; match: boolean };

/**
 * Cuts `text` into plain and matching runs for highlighting. Overlapping or
 * touching matches merge into one run.
 */
export const highlightMatches = (text: string, rawQuery: string): TextSegment[] => {
  const words = queryWords(rawQuery);
  if (!words.length || !text) return [{ text, match: false }];
  const { folded, toOriginal } = foldWithMap(text);

  const ranges: [number, number][] = [];
  words.forEach((word) => {
    let from = folded.indexOf(word);
    while (from !== -1) {
      ranges.push([toOriginal[from], toOriginal[from + word.length]]);
      from = folded.indexOf(word, from + word.length);
    }
  });
  if (!ranges.length) return [{ text, match: false }];

  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  ranges.forEach(([start, end]) => {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  });

  const segments: TextSegment[] = [];
  let cursor = 0;
  merged.forEach(([start, end]) => {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  });
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
};
