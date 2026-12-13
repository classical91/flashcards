import { useEffect, useRef, useState } from "react";
import { Deck } from "../data/deckBuilder";
import {
  MIN_QUIZ_CARDS,
  QUIZ_CHOICE_COUNTS,
  QUIZ_PROMPT_SIDES,
  QUIZ_QUESTION_COUNTS,
  QuizPromptSide,
  QuizQuestion,
  QuizSettings,
  buildQuiz,
  countQuizzableCards,
  loadQuizSettings,
  saveQuizSettings,
} from "../lib/quiz";

const PROMPT_SIDE_LABELS: Record<QuizPromptSide, string> = {
  term: "Word → definition",
  definition: "Definition → word",
  mixed: "Mixed",
};

const CHOICE_LETTERS = "ABCDEF";

type QuizOverlayProps = {
  show: boolean;
  deck: Deck;
  starredCardIds: Set<string>;
  /** Opens with the starred list chosen, e.g. while studying starred cards. */
  initialStarredOnly: boolean;
  onClose: () => void;
};

type Answer = { questionIndex: number; chosenIndex: number };

type Phase =
  | { kind: "setup" }
  | { kind: "play"; questions: QuizQuestion[]; index: number; answers: Answer[] }
  | { kind: "done"; questions: QuizQuestion[]; answers: Answer[] };

function OptionGroup<T extends string | number>({
  label,
  options,
  value,
  onChange,
  format,
  isDisabled,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  format: (value: T) => string;
  isDisabled?: (value: T) => boolean;
}) {
  return (
    <div className="quiz-setting">
      <span className="quiz-setting-label">{label}</span>
      <div className="quiz-setting-options" role="group" aria-label={label}>
        {options.map((option) => (
          <button
            key={String(option)}
            className={`quiz-option-btn${option === value ? " active" : ""}`}
            aria-pressed={option === value}
            disabled={isDisabled?.(option)}
            onClick={() => onChange(option)}
          >
            {format(option)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function QuizOverlay({ show, deck, starredCardIds, initialStarredOnly, onClose }: QuizOverlayProps) {
  const [settings, setSettings] = useState<QuizSettings>(() => {
    const saved = loadQuizSettings();
    return initialStarredOnly ? { ...saved, cardSource: "starred" } : saved;
  });
  const [phase, setPhase] = useState<Phase>({ kind: "setup" });
  const [message, setMessage] = useState("");
  const nextRef = useRef<HTMLButtonElement>(null);

  const updateSettings = (patch: Partial<QuizSettings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      saveQuizSettings(next);
      return next;
    });
    setMessage("");
  };

  const starredCards = deck.cards.filter((card) => starredCardIds.has(card.id));
  const sourceCards = settings.cardSource === "starred" ? starredCards : deck.cards;
  const available = countQuizzableCards(sourceCards);
  const deckQuizzable = countQuizzableCards(deck.cards);

  const startQuiz = (cards = sourceCards) => {
    const questions = buildQuiz(cards, deck.cards, settings);
    if (questions.length === 0) {
      setMessage(
        deckQuizzable < MIN_QUIZ_CARDS
          ? `A quiz needs at least ${MIN_QUIZ_CARDS} cards with both a word and a definition.`
          : "There are no cards to quiz on with these settings.",
      );
      return;
    }
    setMessage("");
    setPhase({ kind: "play", questions, index: 0, answers: [] });
  };

  const current = phase.kind === "play" ? phase.questions[phase.index] : null;
  const currentAnswer =
    phase.kind === "play" ? phase.answers.find((a) => a.questionIndex === phase.index) : undefined;

  const goNext = () => {
    setPhase((p) => {
      if (p.kind !== "play") return p;
      if (p.index + 1 >= p.questions.length) {
        return { kind: "done", questions: p.questions, answers: p.answers };
      }
      return { ...p, index: p.index + 1 };
    });
  };

  const choose = (chosenIndex: number) => {
    if (phase.kind !== "play" || currentAnswer || !current) return;
    setPhase({ ...phase, answers: [...phase.answers, { questionIndex: phase.index, chosenIndex }] });
  };

  // After a correct answer with auto-advance on, move on after a short beat.
  useEffect(() => {
    if (!currentAnswer || !current) return;
    if (settings.autoAdvance && currentAnswer.chosenIndex === current.correctIndex) {
      const timer = window.setTimeout(goNext, 700);
      return () => window.clearTimeout(timer);
    }
    nextRef.current?.focus();
  }, [currentAnswer, current, settings.autoAdvance]);

  // Number keys pick a choice, Enter moves on, Escape closes.
  useEffect(() => {
    if (!show) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (phase.kind !== "play" || !current) return;
      const number = Number(event.key);
      if (!currentAnswer && Number.isInteger(number) && number >= 1 && number <= current.choices.length) {
        event.preventDefault();
        choose(number - 1);
      } else if (currentAnswer && event.key === "Enter" && document.activeElement !== nextRef.current) {
        event.preventDefault();
        goNext();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!show) return null;

  const renderSetup = () => (
    <>
      <p className="quiz-intro">
        Answer multiple-choice questions built from this deck. Wrong answers are taken from the
        other cards in the deck.
      </p>
      <OptionGroup
        label="Cards"
        options={["all", "starred"] as const}
        value={settings.cardSource}
        onChange={(cardSource) => updateSettings({ cardSource })}
        format={(source) =>
          source === "all" ? `All (${deckQuizzable})` : `Starred (${countQuizzableCards(starredCards)})`
        }
        isDisabled={(source) => source === "starred" && starredCards.length === 0}
      />
      <OptionGroup
        label="Questions"
        options={QUIZ_QUESTION_COUNTS}
        value={settings.questionCount}
        onChange={(questionCount) => updateSettings({ questionCount })}
        format={(count) => (count === 0 ? `All` : String(count))}
      />
      <OptionGroup
        label="Choices per question"
        options={QUIZ_CHOICE_COUNTS}
        value={settings.choiceCount}
        onChange={(choiceCount) => updateSettings({ choiceCount })}
        format={String}
      />
      <OptionGroup
        label="Show"
        options={QUIZ_PROMPT_SIDES}
        value={settings.promptSide}
        onChange={(promptSide) => updateSettings({ promptSide })}
        format={(side) => PROMPT_SIDE_LABELS[side]}
      />
      <label className="quiz-toggle">
        <input
          type="checkbox"
          checked={settings.autoAdvance}
          onChange={(e) => updateSettings({ autoAdvance: e.target.checked })}
        />
        Go to the next question automatically after a correct answer
      </label>
      {settings.questionCount !== 0 && settings.questionCount > available && available > 0 && (
        <p className="quiz-note">
          This list has {available} card{available === 1 ? "" : "s"}, so the quiz will have at most{" "}
          {available} question{available === 1 ? "" : "s"}.
        </p>
      )}
      {deckQuizzable > 0 && deckQuizzable < settings.choiceCount && (
        <p className="quiz-note">
          The deck has only {deckQuizzable} cards, so questions will have fewer than{" "}
          {settings.choiceCount} choices.
        </p>
      )}
      {message && <p className="quiz-message" role="alert">{message}</p>}
      <div className="modal-actions">
        <button className="mini-btn" onClick={onClose}>Cancel</button>
        <button className="mini-btn primary" onClick={() => startQuiz()} disabled={available === 0}>
          Start quiz
        </button>
      </div>
    </>
  );

  const renderQuestion = () => {
    if (phase.kind !== "play" || !current) return null;
    const total = phase.questions.length;
    const answered = !!currentAnswer;
    const correctSoFar = phase.answers.filter(
      (a) => a.chosenIndex === phase.questions[a.questionIndex].correctIndex,
    ).length;
    return (
      <>
        <div className="quiz-progress">
          <span>
            Question {phase.index + 1} of {total}
          </span>
          <span>
            {correctSoFar} / {phase.answers.length} correct
          </span>
        </div>
        <div className="quiz-progress-bar" aria-hidden="true">
          <span style={{ width: `${(phase.answers.length / total) * 100}%` }} />
        </div>
        <div className="quiz-prompt-label">
          {current.shows === "term" ? "What does this word mean?" : "Which word fits this definition?"}
        </div>
        <div className={`quiz-prompt quiz-prompt-${current.shows}`}>{current.prompt}</div>
        <div className="quiz-choices" role="group" aria-label="Choices">
          {current.choices.map((choice, i) => {
            let state = "";
            if (answered) {
              if (i === current.correctIndex) state = " correct";
              else if (i === currentAnswer.chosenIndex) state = " wrong";
              else state = " dimmed";
            }
            return (
              <button
                key={i}
                className={`quiz-choice${state}`}
                onClick={() => choose(i)}
                disabled={answered}
                aria-label={`${CHOICE_LETTERS[i]}: ${choice}`}
              >
                <span className="quiz-choice-key">{i + 1}</span>
                <span className="quiz-choice-text">{choice}</span>
              </button>
            );
          })}
        </div>
        <div className="quiz-feedback" aria-live="polite">
          {answered &&
            (currentAnswer.chosenIndex === current.correctIndex ? (
              <span className="quiz-feedback-correct">Correct!</span>
            ) : (
              <span className="quiz-feedback-wrong">Not quite — the right answer is highlighted.</span>
            ))}
        </div>
        <div className="modal-actions">
          <button className="mini-btn" onClick={() => setPhase({ kind: "setup" })}>
            End quiz
          </button>
          <button ref={nextRef} className="mini-btn primary" onClick={goNext} disabled={!answered}>
            {phase.index + 1 >= total ? "See results" : "Next"}
          </button>
        </div>
      </>
    );
  };

  const renderResults = () => {
    if (phase.kind !== "done") return null;
    const total = phase.questions.length;
    const missed = phase.answers.filter((a) => a.chosenIndex !== phase.questions[a.questionIndex].correctIndex);
    const score = total - missed.length;
    const percent = Math.round((score / total) * 100);
    const missedCards = deck.cards.filter((card) =>
      missed.some((a) => phase.questions[a.questionIndex].cardId === card.id),
    );
    return (
      <>
        <div className="quiz-score">
          <strong>{percent}%</strong>
          <span>
            {score} of {total} correct
          </span>
        </div>
        {missed.length > 0 ? (
          <div className="quiz-missed">
            <div className="quiz-setting-label">Missed</div>
            <ul>
              {missed.map((a) => {
                const q = phase.questions[a.questionIndex];
                return (
                  <li key={a.questionIndex}>
                    <div className="quiz-missed-prompt">{q.prompt}</div>
                    <div className="quiz-missed-answer">✓ {q.choices[q.correctIndex]}</div>
                    <div className="quiz-missed-chosen">✗ {q.choices[a.chosenIndex]}</div>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : (
          <p className="quiz-intro">A perfect score — nicely done.</p>
        )}
        <div className="modal-actions">
          <button className="mini-btn" onClick={onClose}>Close</button>
          <button className="mini-btn" onClick={() => setPhase({ kind: "setup" })}>Settings</button>
          {missedCards.length > 0 && (
            <button className="mini-btn" onClick={() => startQuiz(missedCards)}>
              Retry missed ({missedCards.length})
            </button>
          )}
          <button className="mini-btn primary" onClick={() => startQuiz()}>New quiz</button>
        </div>
      </>
    );
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Quiz: ${deck.title}`}
      onClick={(e) => { if (e.target === e.currentTarget && phase.kind !== "play") onClose(); }}
    >
      <section className="modal quiz-modal">
        <div className="panel-card-head">
          <strong>Quiz &mdash; {deck.title}</strong>
          <button className="link-btn" onClick={onClose}>Close</button>
        </div>
        {phase.kind === "setup" && renderSetup()}
        {phase.kind === "play" && renderQuestion()}
        {phase.kind === "done" && renderResults()}
      </section>
    </div>
  );
}
