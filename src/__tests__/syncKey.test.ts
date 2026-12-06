import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { SYNC_KEY_STORAGE_KEY } from "../lib/constants";
import { loadSyncKey } from "../lib/storage";
import { isSyncKeyValid } from "../lib/sync";

const createStorage = (initialValue?: string) => {
  let value = initialValue ?? null;

  return {
    getItem: vi.fn(() => value),
    setItem: vi.fn((_key: string, nextValue: string) => {
      value = nextValue;
    }),
  };
};

describe("loadSyncKey", () => {
  it("preserves an existing valid saved sync key", () => {
    const storage = createStorage("existing-private-key");

    expect(loadSyncKey(storage)).toBe("existing-private-key");
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("generates and stores a private sync key when no valid saved key exists", () => {
    const storage = createStorage("bad");
    const syncKey = loadSyncKey(storage);

    expect(isSyncKeyValid(syncKey)).toBe(true);
    expect(syncKey.startsWith("fc_")).toBe(true);
    expect(storage.setItem).toHaveBeenCalledWith(SYNC_KEY_STORAGE_KEY, syncKey);
  });

  it("still returns a usable key when storage throws", () => {
    const storage = {
      getItem: vi.fn(() => {
        throw new Error("SecurityError");
      }),
      setItem: vi.fn(() => {
        throw new Error("QuotaExceededError");
      }),
    };

    expect(isSyncKeyValid(loadSyncKey(storage))).toBe(true);
  });
});

// FC-001: Vite inlines every `import.meta.env.VITE_*` it sees into the public
// bundle, so a sync key read that way would be visible to every visitor.
describe("client bundle", () => {
  const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
  const sourceFiles = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sourceFiles(path);
      return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });

  it("never reads a sync key from build-time environment variables", () => {
    const offenders = sourceFiles(srcRoot).filter((file) =>
      /VITE_[A-Z_]*SYNC_KEY/.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
