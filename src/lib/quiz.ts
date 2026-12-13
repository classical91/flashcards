import { Flashcard } from "../data/deckBuilder";

/**
 * Multiple-choice quiz built from a deck's own cards: each question shows one
 * side of a card and offers the matching other side among wrong answers taken
 * from the rest of the deck.
 */

export const QUIZ_SETTINGS_STORAGE_KEY = "flashcards.quizSettings.v1";

/** `0` means every card in the deck. */
export const QUIZ_QUESTION_COUNTS = [5, 10, 20, 0] as const;
export const QUIZ_CHOICE_COUNTS = [2, 3, 4, 5, 6] as const;

/**
 * What the question shows. "term" asks for the definition of a word,
 * "definition" asks for the word that fits a definition, "mixed" alternates
 * at random.
 */
export const QUIZ_PROMPT_SIDES = ["term", "definition", "mixed"] as const;
export type QuizPromptSide = (typeof QUIZ_PROMPT_SIDES)[number];

export type QuizCardSource = "all" | "starred";

export type QuizSettings = {
  questionCount: (typeof QUIZ_QUESTION_COUNTS)[number];
  choiceCount: (typeof QUIZ_CHOICE_COUNTS)[number];
  promptSide: QuizPromptSide;
  cardSource: QuizCardSource;
  /** Move to the next question on its own after a correct answer. */
  autoAdvance: boolean;
};

export const DEFAULT_QUIZ_SETTINGS: QuizSettings = {
  questionCount: 10,
  choiceCount: 4,
  promptSide: "term",
  cardSource: "all",
  autoAdvance: false,
};

export type QuizQuestion = {
  cardId: string;
  /** The side of the card that was shown. */
  shows: "term" | "definition";
  prompt: string;
  choices: string[];
  correctIndex: number;
};

/** Fewest distinct answers a deck needs for a question to have a wrong choice. */
export const MIN_QUIZ_CARDS = 2;

/** Reads saved settings, keeping only values the quiz still offers. */
export function normalizeQuizSettings(raw: unknown): QuizSettings {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick = <T>(options: readonly T[], candidate: unknown, fallback: T): T =>
    options.includes(candidate as T) ? (candidate as T) : fallback;
  return {
    questionCount: pick(QUIZ_QUESTION_COUNTS, value.questionCount, DEFAULT_QUIZ_SETTINGS.questionCount),
    choiceCount: pick(QUIZ_CHOICE_COUNTS, value.choiceCount, DEFAULT_QUIZ_SETTINGS.choiceCount),
    promptSide: pick(QUIZ_PROMPT_SIDES, value.promptSide, DEFAULT_QUIZ_SETTINGS.promptSide),
    cardSource: pick(["all", "starred"] as const, value.cardSource, DEFAULT_QUIZ_SETTINGS.cardSource),
    autoAdvance:
      typeof value.autoAdvance === "boolean" ? value.autoAdvance : DEFAULT_QUIZ_SETTINGS.autoAdvance,
  };
}

export function loadQuizSettings(): QuizSettings {
  try {
    const raw = window.localStorage.getItem(QUIZ_SETTINGS_STORAGE_KEY);
    return normalizeQuizSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return DEFAULT_QUIZ_SETTINGS;
  }
}

export function saveQuizSettings(settings: QuizSettings) {
  try {
    window.localStorage.setItem(QUIZ_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {}
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Answers compare without case or surrounding space, so "Joy" and "joy " count as one. */
function answerKey(text: string) {
  return text.trim().toLowerCase();
}

/**
 * Builds the questions for one quiz.
 *
 * `cards` are the cards being asked about; `pool` is where wrong answers come
 * from (normally the whole deck, so a starred-only quiz still has enough
 * distractors). A card whose answer is blank is skipped. Two cards with the
 * same answer never appear as two choices of one question, since both would
 * be right.
 */
export function buildQuiz(
  cards: Flashcard[],
  pool: Flashcard[],
  settings: Pick<QuizSettings, "questionCount" | "choiceCount" | "promptSide">,
  random: () => number = Math.random,
): QuizQuestion[] {
  const usable = cards.filter((card) => card.term.trim() && card.definition.trim());
  const picked = shuffle(usable, random);
  const limit = settings.questionCount === 0 ? picked.length : settings.questionCount;

  const questions: QuizQuestion[] = [];
  for (const card of picked) {
    if (questions.length >= limit) break;
    const shows: "term" | "definition" =
      settings.promptSide === "mixed" ? (random() < 0.5 ? "term" : "definition") : settings.promptSide;
    const answerSide = shows === "term" ? "definition" : "term";
    const answer = card[answerSide].trim();
    const prompt = card[shows].trim();

    const seen = new Set([answerKey(answer)]);
    const distractors: string[] = [];
    for (const other of shuffle(pool, random)) {
      if (distractors.length >= settings.choiceCount - 1) break;
      if (other.id === card.id) continue;
      const text = other[answerSide].trim();
      const key = answerKey(text);
      if (!text || seen.has(key)) continue;
      seen.add(key);
      distractors.push(text);
    }
    if (distractors.length === 0) continue;

    const choices = shuffle([answer, ...distractors], random);
    questions.push({
      cardId: card.id,
      shows,
      prompt,
      choices,
      correctIndex: choices.indexOf(answer),
    });
  }
  return questions;
}

/** How many distinct, non-blank answers the deck can offer on either side. */
export function countQuizzableCards(cards: Flashcard[]) {
  return cards.filter((card) => card.term.trim() && card.definition.trim()).length;
}
