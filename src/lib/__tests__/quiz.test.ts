import { describe, expect, it } from "vitest";
import { buildQuiz, normalizeQuizSettings, DEFAULT_QUIZ_SETTINGS } from "../quiz";

const cards = Array.from({ length: 8 }, (_, i) => ({
  id: `c${i}`,
  term: `word${i}`,
  definition: `meaning ${i}`,
}));

function seeded(seed = 1) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

describe("buildQuiz", () => {
  it("asks the requested number of questions with the right answer among the choices", () => {
    const quiz = buildQuiz(cards, cards, { questionCount: 5, choiceCount: 4, promptSide: "term" }, seeded());
    expect(quiz).toHaveLength(5);
    for (const q of quiz) {
      const card = cards.find((c) => c.id === q.cardId)!;
      expect(q.prompt).toBe(card.term);
      expect(q.choices).toHaveLength(4);
      expect(q.choices[q.correctIndex]).toBe(card.definition);
      expect(new Set(q.choices).size).toBe(4);
    }
    expect(new Set(quiz.map((q) => q.cardId)).size).toBe(5);
  });

  it("uses every card when the count is 0 and caps choices at what the deck has", () => {
    const small = cards.slice(0, 3);
    const quiz = buildQuiz(small, small, { questionCount: 0, choiceCount: 6, promptSide: "definition" }, seeded(7));
    expect(quiz).toHaveLength(3);
    for (const q of quiz) {
      expect(q.shows).toBe("definition");
      expect(q.choices).toHaveLength(3);
      expect(q.choices[q.correctIndex]).toBe(small.find((c) => c.id === q.cardId)!.term);
    }
  });

  it("draws wrong answers from the pool and never offers a duplicate answer", () => {
    const dupes = [...cards, { id: "dup", term: "other", definition: "MEANING 0" }];
    const quiz = buildQuiz([cards[0]], dupes, { questionCount: 0, choiceCount: 6, promptSide: "term" }, seeded(3));
    expect(quiz).toHaveLength(1);
    const lower = quiz[0].choices.map((c) => c.toLowerCase());
    expect(new Set(lower).size).toBe(lower.length);
  });

  it("skips cards that cannot get a wrong choice", () => {
    expect(buildQuiz([cards[0]], [cards[0]], DEFAULT_QUIZ_SETTINGS)).toEqual([]);
  });

  it("mixes sides when asked", () => {
    const quiz = buildQuiz(cards, cards, { questionCount: 0, choiceCount: 3, promptSide: "mixed" }, seeded(11));
    expect(new Set(quiz.map((q) => q.shows))).toEqual(new Set(["term", "definition"]));
  });
});

describe("normalizeQuizSettings", () => {
  it("falls back to defaults for missing or unknown values", () => {
    expect(normalizeQuizSettings(null)).toEqual(DEFAULT_QUIZ_SETTINGS);
    expect(normalizeQuizSettings({ questionCount: 7, choiceCount: 3, promptSide: "x", autoAdvance: true })).toEqual({
      ...DEFAULT_QUIZ_SETTINGS,
      choiceCount: 3,
      autoAdvance: true,
    });
  });
});
