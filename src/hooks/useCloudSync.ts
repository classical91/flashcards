import { startTransition, useEffect, useRef, useState } from "react";
import { defaultDeckId } from "../data/decks";
import {
  LibrarySnapshot,
  createLibrarySnapshot,
  parseLibrarySnapshot,
} from "../data/librarySnapshot";
import { SYNC_KEY_STORAGE_KEY } from "../lib/constants";
import { flattenDecks } from "../lib/deckUtils";
import { LibraryState, mergeLibraryState } from "../lib/merge";
import { loadSyncKey, safeRemoveItem, safeSetItem } from "../lib/storage";
import {
  createSyncKey,
  fetchCloudSnapshot,
  isSyncKeyValid,
  normalizeSyncKey,
  saveSnapshotToCloud,
} from "../lib/sync";
import { SyncCoordinator, SyncToken, createSyncCoordinator } from "../lib/syncCoordinator";
import { SyncState } from "../lib/types";

type UseCloudSyncOptions = {
  libraryState: LibraryState;
  selectedDeckId: string;
  /**
   * Writes a completed merge back into the app. Called with the merged state
   * rather than a set of setters so every merge lands in one render, and so
   * the hook never has to know how the app splits that state up.
   */
  applyMergedState: (state: LibraryState, selectedDeckId: string) => void;
};

export type CloudSync = {
  syncKeyInput: string;
  syncState: SyncState;
  syncMessage: string;
  onSyncKeyInputChange: (value: string) => void;
  onApplySyncKey: () => void;
  onGenerateSyncKey: () => void;
  onLoadFromCloud: () => void;
  onSaveToCloud: () => void;
  /**
   * The sync key of the cloud library this device uses, whether it is still
   * connecting or already connected; null without one.
   */
  librarySyncKey: string | null;
  /** The sync key whose cloud library this device is connected to, if any. */
  connectedSyncKey: string | null;
  /**
   * Bumps on every successful load or save, so things that read from the
   * cloud alongside the library (the Card of the Day) know when the cloud has
   * caught up with this device.
   */
  syncGeneration: number;
};

const toSnapshot = (state: LibraryState, selectedDeckId: string): LibrarySnapshot =>
  createLibrarySnapshot({
    librarySections: state.librarySections,
    deckProgress: state.deckProgress,
    selectedDeckId,
    tombstones: state.tombstones,
    preferences: state.preferences,
  });

const toLibraryState = (snapshot: LibrarySnapshot): LibraryState => ({
  librarySections: snapshot.librarySections,
  deckProgress: snapshot.deckProgress,
  tombstones: snapshot.tombstones,
  preferences: snapshot.preferences,
});

/**
 * Owns all cloud-sync concerns: the sync key, connection lifecycle, conflict
 * resolution, and the debounced auto-save. It reads the live library state
 * through props and writes merges back through `applyMergedState`.
 *
 * Ordering and staleness are handled by a sync coordinator (see
 * syncCoordinator.ts): every request belongs to one connection, results from
 * a connection that has since been replaced are dropped, revisions are kept
 * per key, and saves never overlap.
 */
export function useCloudSync({
  libraryState,
  selectedDeckId,
  applyMergedState,
}: UseCloudSyncOptions): CloudSync {
  // Read once: calling loadSyncKey twice would mint two different keys on a
  // browser whose storage refuses writes.
  const [initialSyncKey] = useState(() => loadSyncKey());
  const [syncKey, setSyncKey] = useState(initialSyncKey);
  const [syncKeyInput, setSyncKeyInput] = useState(initialSyncKey);
  // A device with a key starts out connecting — the effect below begins at
  // once — so the very first render already says so rather than "idle". The
  // Card of the Day reads this to avoid flashing a pick the cloud will replace.
  const [syncState, setSyncState] = useState<SyncState>(() =>
    isSyncKeyValid(syncKey) ? "loading" : "idle",
  );
  const [syncMessage, setSyncMessage] = useState(
    "Cloud sync uses this private key. Anyone with the key can access or edit this cloud library.",
  );

  const cloudSyncReadyRef = useRef(false);
  const [connectedSyncKey, setConnectedSyncKey] = useState<string | null>(null);
  const [syncGeneration, setSyncGeneration] = useState(0);
  const cloudSyncLoadKeyRef = useRef("");
  // Bumped to reconnect to the key already in use (Apply on the same key).
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const coordinatorRef = useRef<SyncCoordinator<LibrarySnapshot> | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = createSyncCoordinator<LibrarySnapshot>(saveSnapshotToCloud);
  }
  const coordinator = coordinatorRef.current;

  // Effects below run against whatever the app state was when they were
  // scheduled, so read it through refs instead of closing over stale props.
  const libraryStateRef = useRef(libraryState);
  libraryStateRef.current = libraryState;
  const selectedDeckIdRef = useRef(selectedDeckId);
  selectedDeckIdRef.current = selectedDeckId;
  const applyMergedStateRef = useRef(applyMergedState);
  applyMergedStateRef.current = applyMergedState;

  // The ref gates auto-save without re-rendering; the state lets the app see
  // which library it is connected to. They change together.
  const setCloudSyncReady = (readyKey: string | null) => {
    cloudSyncReadyRef.current = readyKey !== null;
    setConnectedSyncKey(readyKey);
  };
  const disconnect = () => {
    coordinator.disconnect();
    setCloudSyncReady(null);
  };
  const markSynced = () => setSyncGeneration((generation) => generation + 1);

  const mergeRemoteSnapshot = (remoteSnapshot: LibrarySnapshot, preferRemoteSelection: boolean) => {
    const merged = mergeLibraryState(libraryStateRef.current, toLibraryState(remoteSnapshot));
    const mergedDeckIds = new Set(flattenDecks(merged.librarySections).map((deck) => deck.id));
    const localSelection = selectedDeckIdRef.current;
    const remoteSelection = remoteSnapshot.selectedDeckId;
    const nextSelectedDeckId = preferRemoteSelection
      ? mergedDeckIds.has(remoteSelection)
        ? remoteSelection
        : localSelection
      : mergedDeckIds.has(localSelection)
        ? localSelection
        : remoteSelection;
    startTransition(() => {
      applyMergedStateRef.current(
        merged,
        mergedDeckIds.has(nextSelectedDeckId) ? nextSelectedDeckId : defaultDeckId,
      );
    });
  };

  const saveWithConflictResolution = (token: SyncToken) =>
    coordinator.save(
      token,
      () => toSnapshot(libraryStateRef.current, selectedDeckIdRef.current),
      (remote) => {
        const remoteSnapshot = parseLibrarySnapshot(remote);
        if (!remoteSnapshot) {
          throw new Error("Cloud library changed in an unexpected format.");
        }
        // Merging changes the library state, which schedules the next
        // auto-save with the merged result and the revision just learned.
        mergeRemoteSnapshot(remoteSnapshot, false);
      },
    );

  const onSyncKeyInputChange = (value: string) => {
    disconnect();
    setSyncKeyInput(value);
  };

  const onApplySyncKey = () => {
    const nextSyncKey = normalizeSyncKey(syncKeyInput);
    if (!isSyncKeyValid(nextSyncKey)) {
      disconnect();
      setSyncState("error");
      setSyncMessage(
        "Sync keys must be 8-120 characters and use only letters, numbers, hyphens, or underscores.",
      );
      return;
    }
    disconnect();
    setSyncKey(nextSyncKey);
    setSyncKeyInput(nextSyncKey);
    if (nextSyncKey === syncKey) {
      // Same key: the connect effect would not run again on its own, which
      // left auto-save off after editing the field and applying it unchanged.
      cloudSyncLoadKeyRef.current = "";
      setReconnectNonce((nonce) => nonce + 1);
    }
    setSyncState("saved");
    setSyncMessage("Sync key is active. Save to cloud here, then load cloud on your phone or PC.");
  };

  const onGenerateSyncKey = () => {
    let nextSyncKey: string;
    try {
      nextSyncKey = createSyncKey();
    } catch (error) {
      setSyncState("error");
      setSyncMessage(error instanceof Error ? error.message : "Could not create a sync key.");
      return;
    }
    disconnect();
    setSyncKey(nextSyncKey);
    setSyncKeyInput(nextSyncKey);
    setSyncState("saved");
    setSyncMessage("New sync key created. Save to cloud to publish this library to your devices.");
  };

  const onLoadFromCloud = async () => {
    const activeSyncKey = normalizeSyncKey(syncKeyInput || syncKey);
    if (!isSyncKeyValid(activeSyncKey)) {
      setSyncState("error");
      setSyncMessage("Enter a valid sync key before loading from cloud.");
      return;
    }
    setCloudSyncReady(null);
    const token = coordinator.connect(activeSyncKey);
    setSyncState("loading");
    setSyncMessage("Loading cloud library...");
    try {
      const payload = await fetchCloudSnapshot(activeSyncKey);
      if (!coordinator.isCurrent(token)) return;
      // This load is the connection for this key; the effect must not
      // repeat it when syncKey changes below.
      cloudSyncLoadKeyRef.current = activeSyncKey;
      if (!payload.exists) {
        setSyncKey(activeSyncKey);
        setSyncKeyInput(activeSyncKey);
        coordinator.setRevision(activeSyncKey, 0);
        setSyncState("error");
        setSyncMessage("No cloud library exists for this key yet. Save it first.");
        return;
      }
      const snapshot = parseLibrarySnapshot(payload.snapshot);
      if (!snapshot) throw new Error("The cloud library was not in the expected format.");
      coordinator.setRevision(
        activeSyncKey,
        typeof payload.revision === "number" ? payload.revision : null,
      );
      mergeRemoteSnapshot(snapshot, true);
      setSyncKey(activeSyncKey);
      setSyncKeyInput(activeSyncKey);
      setCloudSyncReady(activeSyncKey);
      markSynced();
      setSyncState("saved");
      setSyncMessage("Merged the cloud library with this device. New changes will auto-save.");
    } catch (error) {
      if (!coordinator.isCurrent(token)) return;
      setSyncState("error");
      setSyncMessage(error instanceof Error ? error.message : "Could not load from cloud.");
    }
  };

  const onSaveToCloud = async () => {
    const activeSyncKey = normalizeSyncKey(syncKeyInput || syncKey);
    if (!isSyncKeyValid(activeSyncKey)) {
      setSyncState("error");
      setSyncMessage("Enter a valid sync key before saving to cloud.");
      return;
    }
    const existing = coordinator.current();
    const token = existing?.key === activeSyncKey ? existing : coordinator.connect(activeSyncKey);
    setSyncState("saving");
    setSyncMessage("Saving this device's library to cloud...");
    try {
      const result = await saveWithConflictResolution(token);
      if (result === "stale") return;
      cloudSyncLoadKeyRef.current = activeSyncKey;
      setSyncKey(activeSyncKey);
      setSyncKeyInput(activeSyncKey);
      setCloudSyncReady(activeSyncKey);
      if (result === "saved") {
        markSynced();
        setSyncState("saved");
        setSyncMessage("Saved to cloud. Use this key on your phone or PC and load cloud.");
      } else {
        setSyncState("saving");
        setSyncMessage("Merged newer cloud changes with this device. Re-saving...");
      }
    } catch (error) {
      if (!coordinator.isCurrent(token)) return;
      setSyncState("error");
      setSyncMessage(error instanceof Error ? error.message : "Could not save to cloud.");
    }
  };

  useEffect(() => {
    if (syncKey) {
      safeSetItem(SYNC_KEY_STORAGE_KEY, syncKey);
    } else {
      safeRemoveItem(SYNC_KEY_STORAGE_KEY);
    }
  }, [syncKey]);

  useEffect(() => {
    if (!syncKey || cloudSyncLoadKeyRef.current === syncKey) return;
    cloudSyncLoadKeyRef.current = syncKey;
    setCloudSyncReady(null);
    const token = coordinator.connect(syncKey);
    setSyncState("loading");
    setSyncMessage("Connecting this device to cloud...");
    fetchCloudSnapshot(syncKey)
      .then((payload) => {
        if (!coordinator.isCurrent(token)) return;
        if (!payload.exists) {
          coordinator.setRevision(syncKey, 0);
          setCloudSyncReady(null);
          setSyncState("idle");
          setSyncMessage("This private key has no cloud library yet. Save to cloud when ready.");
          return;
        }
        const snapshot = parseLibrarySnapshot(payload.snapshot);
        if (!snapshot) throw new Error("The cloud library was not in the expected format.");
        coordinator.setRevision(
          syncKey,
          typeof payload.revision === "number" ? payload.revision : null,
        );
        mergeRemoteSnapshot(snapshot, false);
        setCloudSyncReady(syncKey);
        markSynced();
        setSyncState("saved");
        setSyncMessage("Cloud sync is active on this device. Changes will auto-save.");
      })
      .catch((error) => {
        if (!coordinator.isCurrent(token)) return;
        cloudSyncLoadKeyRef.current = "";
        setSyncState("error");
        setSyncMessage(error instanceof Error ? error.message : "Could not connect to cloud sync.");
      });
  }, [syncKey, reconnectNonce]);

  useEffect(() => {
    if (!syncKey || !cloudSyncReadyRef.current) return;
    setSyncState("saving");
    setSyncMessage("Auto-saving changes to cloud...");
    const timer = window.setTimeout(() => {
      const token = coordinator.current();
      if (!token || token.key !== syncKey || !cloudSyncReadyRef.current) return;
      saveWithConflictResolution(token)
        .then((result) => {
          if (result === "saved") {
            markSynced();
            setSyncState("saved");
            setSyncMessage("Cloud sync is up to date.");
          } else if (result === "merged") {
            setSyncMessage("Merged newer cloud changes with this device. Re-saving...");
          }
        })
        .catch((error) => {
          if (!coordinator.isCurrent(token)) return;
          setSyncState("error");
          setSyncMessage(error instanceof Error ? error.message : "Cloud auto-save failed.");
        });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [libraryState, selectedDeckId, syncKey]);

  return {
    syncKeyInput,
    syncState,
    syncMessage,
    onSyncKeyInputChange,
    onApplySyncKey,
    onGenerateSyncKey,
    onLoadFromCloud,
    onSaveToCloud,
    librarySyncKey: syncKey || null,
    connectedSyncKey,
    syncGeneration,
  };
}
