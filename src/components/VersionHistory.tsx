import { useState } from "react";
import { LibraryVersion, fetchLibraryHistory } from "../lib/sync";

type VersionHistoryProps = {
  /** The cloud library this device is connected to; history is per library. */
  syncKey: string;
  onRestore: (version: LibraryVersion) => void;
  message: string;
};

const formatWhen = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * Earlier versions of the connected cloud library, loaded on request, each
 * with a Restore button. Restoring itself happens in the app, which owns the
 * library state.
 */
export function VersionHistory({ syncKey, onRestore, message }: VersionHistoryProps) {
  const [versions, setVersions] = useState<LibraryVersion[] | null>(null);
  const [loadedFor, setLoadedFor] = useState("");
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [error, setError] = useState("");

  // A list loaded for another key belongs to another library.
  const shown = loadedFor === syncKey ? versions : null;

  const load = async () => {
    setStatus("loading");
    setError("");
    try {
      const next = await fetchLibraryHistory(syncKey);
      setVersions(next);
      setLoadedFor(syncKey);
      setStatus("idle");
    } catch (loadError) {
      setStatus("error");
      setError(loadError instanceof Error ? loadError.message : "Could not load earlier versions.");
    }
  };

  return (
    <div className="panel-card-section">
      <strong>Earlier versions</strong>
      <p className="hint-text">
        The cloud keeps earlier copies of this library, so a bad save can be undone. Restoring
        replaces the topics, decks and cards on every device with that version; study progress is
        kept.
      </p>
      <div className="panel-card-actions">
        <button className="mini-btn" onClick={load} disabled={status === "loading"}>
          {shown ? "Refresh" : "Show earlier versions"}
        </button>
      </div>
      {status === "error" && <p className="message-line error">{error}</p>}
      {shown && shown.length === 0 && (
        <p className="message-line">No earlier versions are kept for this library yet.</p>
      )}
      {shown && shown.length > 0 && (
        <ul className="version-list">
          {shown.map((version) => (
            <li key={version.revision}>
              <span>
                <span className="version-when">{formatWhen(version.updatedAt)}</span>
                <span className="version-counts">
                  {plural(version.deckCount, "deck")} · {plural(version.cardCount, "card")}
                </span>
              </span>
              <button className="mini-btn" onClick={() => onRestore(version)}>
                Restore
              </button>
            </li>
          ))}
        </ul>
      )}
      {message && <p className="message-line">{message}</p>}
    </div>
  );
}
