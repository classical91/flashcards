import { SHARED_LINKS_STORAGE_KEY } from "./constants";
import { isShareIdValid } from "./share";
import { safeGetItem, safeSetItem } from "./storage";

/**
 * A share link this device created. The manage token is what lets it stop
 * sharing; the server keeps only a hash, so losing it (clearing site data,
 * another browser) means only an admin can remove the link.
 *
 * Kept on this device rather than in the synced library: a share is an
 * action taken from one device, and keeping tokens out of the library keeps
 * them out of every backup file too.
 */
export type SharedLink = {
  shareId: string;
  manageToken: string;
  deckTitle: string;
  createdAt: string;
  expiresAt: string | null;
};

const isSharedLink = (value: unknown): value is SharedLink => {
  if (typeof value !== "object" || value === null) return false;
  const link = value as Record<string, unknown>;
  return (
    typeof link.shareId === "string" &&
    isShareIdValid(link.shareId) &&
    typeof link.manageToken === "string" &&
    typeof link.deckTitle === "string" &&
    typeof link.createdAt === "string" &&
    (link.expiresAt === null || typeof link.expiresAt === "string")
  );
};

/** Newest first, without links that have already expired. */
export const loadSharedLinks = (now = Date.now()): SharedLink[] => {
  try {
    const parsed: unknown = JSON.parse(safeGetItem(SHARED_LINKS_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isSharedLink)
      .filter((link) => link.expiresAt === null || new Date(link.expiresAt).getTime() > now);
  } catch {
    return [];
  }
};

export const saveSharedLinks = (links: SharedLink[]) =>
  safeSetItem(SHARED_LINKS_STORAGE_KEY, JSON.stringify(links));

export const rememberSharedLink = (link: SharedLink) =>
  saveSharedLinks([link, ...loadSharedLinks().filter((item) => item.shareId !== link.shareId)]);

export const forgetSharedLink = (shareId: string) =>
  saveSharedLinks(loadSharedLinks().filter((link) => link.shareId !== shareId));
