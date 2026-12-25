// Which earlier versions of a cloud library the server keeps.
//
// Saves overwrite the library in place, so without history a bad write — a
// device that lost its data saving an empty library, a hostile write with a
// leaked key, an accidental bulk delete — could not be undone. Before each
// update the server may copy the outgoing version into library_history.
//
// Auto-save runs after every edit, so keeping every revision would fill the
// history with near-identical copies minutes apart. Instead the outgoing
// version is kept when the newest kept copy is old enough, or always when
// the incoming save drops a large share of the cards: exactly the write most
// worth being able to undo.

/** Section, deck and card counts for a snapshot, tolerating any shape. */
export const countSnapshot = (snapshot) => {
  const sections = Array.isArray(snapshot?.librarySections) ? snapshot.librarySections : [];
  let decks = 0;
  let cards = 0;
  for (const section of sections) {
    const sectionDecks = Array.isArray(section?.decks) ? section.decks : [];
    decks += sectionDecks.length;
    for (const deck of sectionDecks) {
      cards += Array.isArray(deck?.cards) ? deck.cards.length : 0;
    }
  }
  return { sections: sections.length, decks, cards };
};

/**
 * True when a save takes away enough cards that the version it replaces must
 * be kept regardless of how recently a copy was taken.
 */
export const dropsManyCards = (outgoing, incoming) => {
  const before = countSnapshot(outgoing).cards;
  const after = countSnapshot(incoming).cards;
  const removed = before - after;
  return removed >= 10 && removed >= before * 0.2;
};

/**
 * Whether to keep the outgoing version of a library.
 *
 * @param {object} options
 * @param {unknown} options.outgoing   The snapshot about to be replaced.
 * @param {unknown} options.incoming   The snapshot replacing it.
 * @param {number | null} options.lastArchivedAt  When the newest kept copy was
 *   taken (ms since epoch), or null when there is none.
 * @param {number} options.now
 * @param {number} options.intervalMs  Minimum gap between ordinary copies.
 */
export const shouldArchive = ({ outgoing, incoming, lastArchivedAt, now, intervalMs }) => {
  if (lastArchivedAt === null) return true;
  if (now - lastArchivedAt >= intervalMs) return true;
  return dropsManyCards(outgoing, incoming);
};
