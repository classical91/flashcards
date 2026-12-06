import type { SaveOutcome } from "./sync";

/**
 * Identifies one connection to one cloud library. Every async sync operation
 * carries the token it started under, and drops its result if the token is no
 * longer current — the user switched keys, generated a new one, or started
 * typing another — so a slow response for library A can never be merged into,
 * or move the revision of, library B.
 */
export type SyncToken = { readonly key: string; readonly epoch: number };

export type SaveResult =
  /** The cloud now holds this device's snapshot. */
  | "saved"
  /** The cloud had moved on; its snapshot was handed to `onConflict` to merge. */
  | "merged"
  /** The connection changed while saving; nothing was applied. */
  | "stale";

type SaveSnapshot<Snapshot> = (
  key: string,
  snapshot: Snapshot,
  expectedRevision: number | null,
) => Promise<SaveOutcome>;

/**
 * The race-sensitive half of cloud sync, kept free of React so it can be
 * tested on its own:
 *
 * - Revisions are remembered per library key, never shared across keys.
 * - Every save sends a revision. One that has not been learned yet is sent as
 *   0 ("I expect nothing there"), so an unknown state produces a conflict and
 *   a merge rather than an unconditional overwrite.
 * - Saves run one at a time, in order. Each reads the latest local state when
 *   it starts, so a queued save always sends what is current, and two saves
 *   never race each other with the same revision.
 */
export const createSyncCoordinator = <Snapshot>(saveSnapshot: SaveSnapshot<Snapshot>) => {
  let epoch = 0;
  let connectedKey: string | null = null;
  const revisions = new Map<string, number>();
  let queue: Promise<unknown> = Promise.resolve();

  const isCurrent = (token: SyncToken) => token.epoch === epoch && token.key === connectedKey;

  const revisionFor = (key: string) => revisions.get(key) ?? 0;

  const save = (
    token: SyncToken,
    readSnapshot: () => Snapshot,
    onConflict: (remoteSnapshot: unknown) => void,
  ): Promise<SaveResult> => {
    const run = async (): Promise<SaveResult> => {
      // A library that vanished (deleted by an admin) answers a revisioned
      // save with a conflict and no snapshot; retrying at 0 recreates it from
      // this device. Bounded so a misbehaving server can't spin us.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (!isCurrent(token)) return "stale";
        const outcome = await saveSnapshot(token.key, readSnapshot(), revisionFor(token.key));
        if (!isCurrent(token)) return "stale";

        if (!outcome.conflict) {
          if (outcome.revision !== null) revisions.set(token.key, outcome.revision);
          return "saved";
        }

        const current = outcome.current;
        if (current && current.snapshot !== undefined && current.snapshot !== null) {
          if (typeof current.revision === "number") {
            revisions.set(token.key, current.revision);
          } else {
            revisions.delete(token.key);
          }
          onConflict(current.snapshot);
          return "merged";
        }

        revisions.set(token.key, 0);
      }
      throw new Error("The cloud library kept changing while saving. Try saving again.");
    };

    const result = queue.then(run, run);
    // The queue only orders saves; a failure is reported to this caller and
    // must not block the next one.
    queue = result.catch(() => undefined);
    return result;
  };

  return {
    /** Starts a new connection to `key`, invalidating every older token. */
    connect: (key: string): SyncToken => {
      epoch += 1;
      connectedKey = key;
      return { key, epoch };
    },
    /** Invalidates every outstanding token without starting a new one. */
    disconnect: () => {
      epoch += 1;
      connectedKey = null;
    },
    /** The token of the current connection, or null when disconnected. */
    current: (): SyncToken | null => (connectedKey === null ? null : { key: connectedKey, epoch }),
    isCurrent,
    revisionFor,
    setRevision: (key: string, revision: number | null) => {
      if (revision === null) revisions.delete(key);
      else revisions.set(key, revision);
    },
    save,
  };
};

export type SyncCoordinator<Snapshot> = ReturnType<typeof createSyncCoordinator<Snapshot>>;
