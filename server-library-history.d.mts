// Types for the server's library history policy. The runtime code lives in
// server-library-history.mjs and is plain JS — server.mjs runs untranspiled.

export type SnapshotCounts = { sections: number; decks: number; cards: number };

export declare const countSnapshot: (snapshot: unknown) => SnapshotCounts;
export declare const dropsManyCards: (outgoing: unknown, incoming: unknown) => boolean;
export declare const shouldArchive: (options: {
  outgoing: unknown;
  incoming: unknown;
  lastArchivedAt: number | null;
  now: number;
  intervalMs: number;
}) => boolean;
