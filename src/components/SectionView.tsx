import { Dispatch, SetStateAction, useEffect, useMemo, useState } from "react";
import { Deck, DeckSection } from "../data/deckBuilder";
import { DeckProgress } from "../data/librarySnapshot";
import { DECK_SORT_STORAGE_KEY } from "../lib/constants";
import { DeckSortMode, countLearnedCards, createDeckProgress, getDeckUpdatedAt, sortDecks } from "../lib/deckUtils";
import { formatLastUpdated, formatRelativeTime } from "../lib/format";
import { loadDeckSortMode, safeSetItem } from "../lib/storage";
import { DeckComposer, DeckLastViewed, SectionEditor, ViewState } from "../lib/types";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { Icon } from "./Icons";
import { SwipeRow } from "./SwipeRow";

type ImportPreview = {
  cards: { term: string; definition: string }[];
  invalidLines: string[];
};

const SORT_OPTIONS: { mode: DeckSortMode; label: string; title: string }[] = [
  { mode: "studied", label: "Last studied", title: "Most recently studied decks first" },
  { mode: "newest", label: "Newest", title: "Most recently created decks first" },
  { mode: "oldest", label: "Oldest", title: "First created decks first" },
  { mode: "title", label: "A–Z", title: "Alphabetical by deck name" },
];

type SectionViewProps = {
  section: DeckSection;
  deckProgress: Record<string, DeckProgress>;
  pinnedDeckIds: string[];
  deckLastViewed: DeckLastViewed;
  /** When each deck last lost a card, by deck id. */
  cardDeletions: Record<string, number>;
  deckComposer: DeckComposer | null;
  setDeckComposer: Dispatch<SetStateAction<DeckComposer | null>>;
  deckComposerMessage: string;
  setDeckComposerMessage: (message: string) => void;
  deckImportPreview: ImportPreview;
  sectionEditor: SectionEditor | null;
  setSectionEditor: Dispatch<SetStateAction<SectionEditor | null>>;
  sectionEditorMessage: string;
  setSectionEditorMessage: (message: string) => void;
  setView: (view: ViewState) => void;
  openDeck: (deckId: string) => void;
  openRandomDeck: (decks: Deck[]) => void;
  togglePinDeck: (deckId: string) => void;
  onCreateDeck: (sectionId: string) => void;
  onDeleteDeck: (deckId: string) => void;
  /** Deletes several decks at once, after one confirmation. */
  onDeleteDecks: (deckIds: string[]) => void;
  /** Moves several decks to the end of another topic. */
  onMoveDecks: (deckIds: string[], toSectionId: string) => void;
  /** Every topic, for the move destination picker. */
  librarySections: DeckSection[];
  onUpdateSection: () => void;
  onDeleteSection: (sectionId: string) => void;
};

export function SectionView({
  section,
  deckProgress,
  pinnedDeckIds,
  deckLastViewed,
  cardDeletions,
  deckComposer,
  setDeckComposer,
  deckComposerMessage,
  setDeckComposerMessage,
  deckImportPreview,
  sectionEditor,
  setSectionEditor,
  sectionEditorMessage,
  setSectionEditorMessage,
  setView,
  openDeck,
  openRandomDeck,
  togglePinDeck,
  onCreateDeck,
  onDeleteDeck,
  onDeleteDecks,
  onMoveDecks,
  librarySections,
  onUpdateSection,
  onDeleteSection,
}: SectionViewProps) {
  const isEditingSection = sectionEditor?.sectionId === section.id;
  const [sortMode, setSortMode] = useState(loadDeckSortMode);
  // On touch screens, pin and delete hide behind each deck until it is swiped left.
  const swipeActions = useMediaQuery("(hover: none)");
  const [swipedDeckId, setSwipedDeckId] = useState<string | null>(null);

  // Select mode: tap decks to tick them, then move or delete them together.
  const [isSelecting, setIsSelecting] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [moveTargetId, setMoveTargetId] = useState("");
  // Only decks still in this topic count, so a move or delete empties the
  // selection without either needing to report back.
  const selectedIds = useMemo(
    () => section.decks.filter((deck) => selection.has(deck.id)).map((deck) => deck.id),
    [section.decks, selection],
  );
  const otherTopics = librarySections.filter((s) => s.id !== section.id);

  const exitSelectMode = () => {
    setIsSelecting(false);
    setSelection(new Set());
    setMoveTargetId("");
  };

  // Each topic starts outside select mode.
  useEffect(exitSelectMode, [section.id]);

  // Escape leaves select mode.
  useEffect(() => {
    if (!isSelecting) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") exitSelectMode();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isSelecting]);

  const toggleSelected = (deckId: string) =>
    setSelection((current) => {
      const next = new Set(current);
      if (next.has(deckId)) next.delete(deckId);
      else next.add(deckId);
      return next;
    });

  const moveSelected = () => {
    if (!selectedIds.length || !moveTargetId) return;
    onMoveDecks(selectedIds, moveTargetId);
    setMoveTargetId("");
  };

  // Tapping anywhere outside the deck list (sort buttons, header, blank space)
  // closes an open row. Taps on other decks are handled by the deck itself.
  useEffect(() => {
    if (swipedDeckId === null) return;
    const closeOnOutsideTap = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest(".decks-list")) return;
      setSwipedDeckId(null);
    };
    document.addEventListener("pointerdown", closeOnOutsideTap);
    return () => document.removeEventListener("pointerdown", closeOnOutsideTap);
  }, [swipedDeckId]);

  // In "Last studied" order, opening a deck stamps it in deckLastViewed and so
  // floats it to the top of this list. Never-opened decks keep their order below.
  const orderedDecks = useMemo(
    () => sortDecks(section.decks, sortMode, deckLastViewed),
    [section.decks, sortMode, deckLastViewed],
  );

  const changeSortMode = (mode: DeckSortMode) => {
    setSortMode(mode);
    safeSetItem(DECK_SORT_STORAGE_KEY, mode);
  };

  return (
    <div className="app">
      <header className="topbar">
        <button
          className="topbar-btn topbar-home-btn"
          onClick={() => setView({ kind: "home" })}
          title="Go to home page"
        >
          Home
        </button>
        {/* Stays in the sticky header so the topic is named however far you scroll. */}
        <h1 className="topbar-topic" title={section.title}>
          <span className="topbar-topic-sep" aria-hidden="true">›</span>
          <span className="topbar-topic-text">{section.title}</span>
        </h1>
        <div className="topbar-right">
          <button
            className="topbar-btn"
            onClick={() => openRandomDeck(section.decks)}
            disabled={section.decks.length === 0}
            title="Open a random deck from this topic"
          >
            Random deck
          </button>
          <button
            className="topbar-btn"
            onClick={() => {
              setDeckComposerMessage("");
              setDeckComposer({ sectionId: section.id, title: "", subtitle: "", paste: "" });
            }}
          >
            New deck
          </button>
          <button
            className="topbar-btn"
            onClick={() => {
              setSectionEditorMessage("");
              setSectionEditor(
                isEditingSection
                  ? null
                  : {
                      sectionId: section.id,
                      title: section.title,
                      description: section.description,
                    },
              );
            }}
            title="Rename this topic or change its description"
          >
            {isEditingSection ? "Close edit" : "Edit topic"}
          </button>
          <button
            className="topbar-btn danger-topbar-btn"
            onClick={() => onDeleteSection(section.id)}
          >
            Delete topic
          </button>
        </div>
      </header>

      <div className="section-view-main">
        <div className="section-view-heading">
          <div className="section-view-meta">
            {section.decks.length} {section.decks.length === 1 ? "deck" : "decks"}
            {section.description && (
              <span className="section-view-desc" title={section.description}>
                {" · "}
                {section.description}
              </span>
            )}
          </div>
        </div>

        {isEditingSection && sectionEditor && (
          <div className="panel-card" style={{ marginBottom: 12 }}>
            <div className="panel-card-head">
              <strong>Edit topic</strong>
              <button
                className="link-btn"
                onClick={() => { setSectionEditor(null); setSectionEditorMessage(""); }}
              >
                Close
              </button>
            </div>
            <div className="field">
              <label>Topic name</label>
              <input
                type="text"
                value={sectionEditor.title}
                onChange={(e) =>
                  setSectionEditor((c) => (c ? { ...c, title: e.target.value } : c))
                }
                placeholder="e.g. Greek Mythology"
                autoFocus
              />
            </div>
            <div className="field">
              <label>Description (optional)</label>
              <textarea
                value={sectionEditor.description}
                onChange={(e) =>
                  setSectionEditor((c) => (c ? { ...c, description: e.target.value } : c))
                }
                placeholder="Short note about this topic, or a link to where the cards came from"
              />
            </div>
            <p className="hint-text">
              Renaming a topic keeps its decks, progress and pins.
            </p>
            {sectionEditorMessage && (
              <p className="message-line error">{sectionEditorMessage}</p>
            )}
            <div className="panel-card-actions">
              <button
                className="mini-btn"
                onClick={onUpdateSection}
                disabled={
                  !sectionEditor.title.trim() ||
                  (sectionEditor.title.trim() === section.title &&
                    sectionEditor.description.trim() === section.description)
                }
              >
                Save topic
              </button>
            </div>
          </div>
        )}

        {deckComposer?.sectionId === section.id && (
          <div className="panel-card" style={{ marginBottom: 12 }}>
            <div className="panel-card-head">
              <strong>New deck in {section.title}</strong>
              <button
                className="link-btn"
                onClick={() => { setDeckComposer(null); setDeckComposerMessage(""); }}
              >
                Close
              </button>
            </div>
            <div className="field">
              <label>Deck name</label>
              <input
                type="text"
                value={deckComposer.title}
                onChange={(e) =>
                  setDeckComposer((c) => (c ? { ...c, title: e.target.value } : c))
                }
                placeholder="e.g. Common compliments"
                autoFocus
              />
            </div>
            <div className="field">
              <label>Subtitle (optional)</label>
              <input
                type="text"
                value={deckComposer.subtitle}
                onChange={(e) =>
                  setDeckComposer((c) => (c ? { ...c, subtitle: e.target.value } : c))
                }
                placeholder="Optional note about the deck"
              />
            </div>
            <div className="field">
              <label>Paste cards (optional)</label>
              <textarea
                value={deckComposer.paste}
                onChange={(e) =>
                  setDeckComposer((c) => (c ? { ...c, paste: e.target.value } : c))
                }
                placeholder={"adaptable\ttable to adjust easily\nadmirable\tdeserving respect"}
              />
            </div>
            <p className="hint-text">
              Best results: paste Quizlet-style rows with a tab between term and definition.
            </p>
            <div className="import-stats">
              <span>{deckImportPreview.cards.length} cards ready</span>
              <span>{deckImportPreview.invalidLines.length} skipped lines</span>
            </div>
            {deckComposerMessage && (
              <p className="message-line error">{deckComposerMessage}</p>
            )}
            <div className="panel-card-actions">
              <button className="mini-btn" onClick={() => onCreateDeck(section.id)}>
                Create deck
              </button>
            </div>
          </div>
        )}

        {section.decks.length === 0 ? (
          <div className="empty-state">No decks yet. Use New deck to add one.</div>
        ) : (
          <>
            <div className="deck-sort-bar">
              {section.decks.length > 1 && (
                <>
                  <span className="deck-sort-label">Sort</span>
                  <div className="deck-sort-toggle" role="group" aria-label="Sort decks">
                    {SORT_OPTIONS.map((option) => (
                      <button
                        key={option.mode}
                        className={`deck-sort-btn${sortMode === option.mode ? " active" : ""}`}
                        aria-pressed={sortMode === option.mode}
                        title={option.title}
                        onClick={() => changeSortMode(option.mode)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <button
                className={`mini-btn deck-select-toggle${isSelecting ? " primary" : ""}`}
                aria-pressed={isSelecting}
                title={
                  isSelecting
                    ? "Stop selecting decks"
                    : "Select several decks to move or delete them together"
                }
                onClick={() => {
                  if (isSelecting) exitSelectMode();
                  else {
                    setSwipedDeckId(null);
                    setIsSelecting(true);
                  }
                }}
              >
                {isSelecting ? "Done" : "Select"}
              </button>
            </div>
            {isSelecting && (
              <div className="deck-select-bar" role="toolbar" aria-label="Selected decks">
                <label className="card-move-all">
                  <input
                    type="checkbox"
                    checked={selectedIds.length === section.decks.length}
                    ref={(el) => {
                      if (el) {
                        el.indeterminate =
                          selectedIds.length > 0 && selectedIds.length < section.decks.length;
                      }
                    }}
                    onChange={(e) =>
                      setSelection(
                        e.target.checked ? new Set(section.decks.map((d) => d.id)) : new Set(),
                      )
                    }
                    aria-label="Select all decks"
                  />
                  <span>
                    {selectedIds.length ? `${selectedIds.length} selected` : "Tap decks to select"}
                  </span>
                </label>
                {otherTopics.length > 0 && (
                  <div className="deck-select-move">
                    <select
                      className="card-move-target"
                      value={moveTargetId}
                      onChange={(e) => setMoveTargetId(e.target.value)}
                      aria-label="Topic to move the selected decks to"
                    >
                      <option value="">Move to topic…</option>
                      {otherTopics.map((topic) => (
                        <option key={topic.id} value={topic.id}>
                          {topic.title}
                        </option>
                      ))}
                    </select>
                    <button
                      className="mini-btn primary"
                      disabled={!selectedIds.length || !moveTargetId}
                      onClick={moveSelected}
                    >
                      Move
                    </button>
                  </div>
                )}
                <button
                  className="mini-btn danger"
                  disabled={!selectedIds.length}
                  onClick={() => onDeleteDecks(selectedIds)}
                >
                  Delete
                </button>
              </div>
            )}
            {swipeActions && !isSelecting && (
              <p className="deck-swipe-hint">Swipe a deck left to pin or delete it.</p>
            )}
            <div className="decks-list">
              {orderedDecks.map((deck) => {
                const progress = deckProgress[deck.id] ?? createDeckProgress(deck);
                const learned = countLearnedCards(deck, progress);
                const total = deck.cards.length;
                const ratio = total ? learned / total : 0;
                const lastViewedAt = deckLastViewed[deck.id];
                const lastUpdated = formatLastUpdated(
                  getDeckUpdatedAt(deck, cardDeletions[deck.id]),
                );
                const isPinned = pinnedDeckIds.includes(deck.id);
                const isSelected = selection.has(deck.id);

                if (isSelecting) {
                  return (
                    <label
                      key={deck.id}
                      className={`deck-card deck-card-selectable${isSelected ? " selected" : ""}`}
                    >
                      <input
                        type="checkbox"
                        className="card-editor-select deck-card-checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelected(deck.id)}
                        aria-label={`Select ${deck.title}`}
                      />
                      <div className="deck-card-info">
                        <div className="deck-card-title">
                          <span className="deck-card-title-text">{deck.title}</span>
                        </div>
                        <div className="deck-card-subtitle">{deck.subtitle}</div>
                        <div className="deck-card-updated">{lastUpdated}</div>
                      </div>
                      <div className="deck-card-stats">
                        <span>{total} cards</span>
                        <span>{learned} learned</span>
                      </div>
                    </label>
                  );
                }

                const card = (
                  <button
                    className="deck-card"
                    onClick={() => {
                      // A tap elsewhere while a row is swiped open just closes it.
                      if (swipedDeckId !== null) {
                        setSwipedDeckId(null);
                        return;
                      }
                      openDeck(deck.id);
                    }}
                  >
                    <div className="deck-card-info">
                      <div className="deck-card-title">
                        <span className="deck-card-title-text">{deck.title}</span>
                        {swipeActions && isPinned && (
                          <span className="deck-card-pinned-mark" title="Pinned">
                            <Icon name="pin" size={12} />
                          </span>
                        )}
                        {lastViewedAt !== undefined && (
                          <span className="deck-card-viewed">
                            {formatRelativeTime(lastViewedAt)}
                          </span>
                        )}
                      </div>
                      <div className="deck-card-subtitle">{deck.subtitle}</div>
                      <div className="progress-bar-track">
                        <div
                          className="progress-bar-fill"
                          style={{ width: `${ratio * 100}%` }}
                        />
                      </div>
                      <div className="deck-card-updated">{lastUpdated}</div>
                    </div>
                    <div className="deck-card-stats">
                      <span>{total} cards</span>
                      <span>{learned} learned</span>
                      <span className="section-card-arrow">›</span>
                    </div>
                  </button>
                );

                if (swipeActions) {
                  return (
                    <SwipeRow
                      key={deck.id}
                      isOpen={swipedDeckId === deck.id}
                      onOpen={() => setSwipedDeckId(deck.id)}
                      onClose={() =>
                        setSwipedDeckId((current) => (current === deck.id ? null : current))
                      }
                      actions={
                        <>
                          <button
                            className={`swipe-action swipe-action-pin${isPinned ? " pinned" : ""}`}
                            onClick={() => {
                              togglePinDeck(deck.id);
                              setSwipedDeckId(null);
                            }}
                          >
                            <Icon name="pin" size={18} />
                            <span>{isPinned ? "Unpin" : "Pin"}</span>
                          </button>
                          <button
                            className="swipe-action swipe-action-delete"
                            onClick={() => {
                              setSwipedDeckId(null);
                              onDeleteDeck(deck.id);
                            }}
                          >
                            <Icon name="trash" size={18} />
                            <span>Delete</span>
                          </button>
                        </>
                      }
                    >
                      {card}
                    </SwipeRow>
                  );
                }

                return (
                  <div key={deck.id} className="deck-card-row">
                    {card}
                    <button
                      className={`deck-card-pin${isPinned ? " pinned" : ""}`}
                      title={isPinned ? "Unpin deck" : "Pin deck"}
                      onClick={() => togglePinDeck(deck.id)}
                    >
                      📌
                    </button>
                    <button
                      className="deck-card-delete"
                      title="Delete deck"
                      onClick={() => onDeleteDeck(deck.id)}
                    >
                      ✕
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
