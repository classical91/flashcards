import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHARED_LINKS_STORAGE_KEY } from "../constants";
import { forgetSharedLink, loadSharedLinks, rememberSharedLink } from "../sharedLinks";

const link = (shareId: string, expiresAt: string | null = null) => ({
  shareId,
  manageToken: `token-${shareId}`,
  deckTitle: `Deck ${shareId}`,
  createdAt: "2026-12-01T00:00:00.000Z",
  expiresAt,
});

let store: Record<string, string>;

beforeEach(() => {
  store = {};
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("shared links on this device (FC-007)", () => {
  it("remembers links newest first and forgets them on revoke", () => {
    rememberSharedLink(link("firstShare01"));
    rememberSharedLink(link("secondShare2"));
    expect(loadSharedLinks().map((item) => item.shareId)).toEqual(["secondShare2", "firstShare01"]);

    forgetSharedLink("firstShare01");
    expect(loadSharedLinks().map((item) => item.shareId)).toEqual(["secondShare2"]);
  });

  it("drops links that have expired", () => {
    rememberSharedLink(link("expiredLink1", "2026-01-01T00:00:00.000Z"));
    rememberSharedLink(link("liveLinkOne1", "2099-01-01T00:00:00.000Z"));
    expect(loadSharedLinks(Date.parse("2026-06-01")).map((item) => item.shareId)).toEqual([
      "liveLinkOne1",
    ]);
  });

  it("ignores malformed or tampered entries", () => {
    store[SHARED_LINKS_STORAGE_KEY] = JSON.stringify([
      link("goodShare123"),
      { shareId: "bad id!", manageToken: "x", deckTitle: "x", createdAt: "x", expiresAt: null },
      { shareId: "noTokenLink1" },
      "nonsense",
    ]);
    expect(loadSharedLinks().map((item) => item.shareId)).toEqual(["goodShare123"]);

    store[SHARED_LINKS_STORAGE_KEY] = "{not json";
    expect(loadSharedLinks()).toEqual([]);
  });
});
