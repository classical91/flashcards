import { useState } from "react";
import { copyText } from "../lib/clipboard";
import { buildShareUrl, revokeSharedDeck } from "../lib/share";
import { SharedLink, forgetSharedLink, loadSharedLinks } from "../lib/sharedLinks";
import { ConfirmDialog } from "../lib/types";

type SharedLinksPanelProps = {
  onClose: () => void;
  confirmAction: (
    message: string,
    action: () => void,
    options?: Pick<ConfirmDialog, "confirmLabel" | "tone">,
  ) => void;
};

const formatDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString(undefined, { dateStyle: "medium" });
};

/** The share links this device created, with a way to stop sharing each. */
export function SharedLinksPanel({ onClose, confirmAction }: SharedLinksPanelProps) {
  const [links, setLinks] = useState<SharedLink[]>(() => loadSharedLinks());
  const [message, setMessage] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const copy = async (link: SharedLink) => {
    const url = buildShareUrl(link.shareId, window.location.origin);
    try {
      await copyText(url);
      setMessage(`Copied the link to "${link.deckTitle}".`);
    } catch {
      setMessage(url);
    }
  };

  const stop = (link: SharedLink) =>
    confirmAction(
      `Stop sharing "${link.deckTitle}"? The link stops working for everyone. Anyone who already ` +
        "added the deck keeps their copy.",
      async () => {
        setBusyId(link.shareId);
        try {
          await revokeSharedDeck(link.shareId, link.manageToken);
          forgetSharedLink(link.shareId);
          setLinks(loadSharedLinks());
          setMessage(`Stopped sharing "${link.deckTitle}".`);
        } catch (error) {
          setMessage(error instanceof Error ? error.message : "That link couldn't be revoked.");
        } finally {
          setBusyId(null);
        }
      },
      { confirmLabel: "Stop sharing", tone: "danger" },
    );

  return (
    <div className="panel-card home-panel">
      <div className="panel-card-head">
        <strong>Share links</strong>
        <button className="link-btn" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="hint-text">
        Links you created on this device. Anyone with a link can add a copy of the deck; stopping a
        link makes it stop working, but copies already added stay.
      </p>
      {links.length === 0 ? (
        <p className="message-line">No share links from this device.</p>
      ) : (
        <ul className="version-list">
          {links.map((link) => (
            <li key={link.shareId}>
              <span>
                <span className="version-when">{link.deckTitle}</span>
                <span className="version-counts">
                  Shared {formatDate(link.createdAt)}
                  {link.expiresAt ? ` · expires ${formatDate(link.expiresAt)}` : ""}
                </span>
              </span>
              <span className="panel-card-actions">
                <button className="mini-btn" onClick={() => copy(link)}>
                  Copy link
                </button>
                <button
                  className="mini-btn"
                  onClick={() => stop(link)}
                  disabled={busyId === link.shareId}
                >
                  Stop sharing
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {message && <p className="message-line">{message}</p>}
    </div>
  );
}
