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

// FC-010: a sync key is the library's only credential, so it must never come
// from Math.random, and its README-stated 96 bits must be real.
describe("createSyncKey randomness (FC-010)", () => {
  it("uses 12 bytes from crypto.getRandomValues, all of them in the key", async () => {
    const { createSyncKey } = await import("../lib/sync");
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation((array) => {
      new Uint8Array(array.buffer).fill(0xab);
      return array;
    });
    try {
      expect(createSyncKey()).toBe(`fc_${"ab".repeat(12)}`);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses rather than falling back to Math.random without Web Crypto", async () => {
    const { createSyncKey, SecureRandomUnavailableError } = await import("../lib/sync");
    const random = vi.spyOn(Math, "random");
    vi.stubGlobal("crypto", undefined);
    try {
      expect(() => createSyncKey()).toThrow(SecureRandomUnavailableError);
      expect(random).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      random.mockRestore();
    }
  });

  it("starts without a key, rather than crashing, when no secure randomness exists", () => {
    vi.stubGlobal("crypto", undefined);
    try {
      const storage = createStorage();
      expect(loadSyncKey(storage)).toBe("");
      expect(storage.setItem).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("no longer contains a Math.random path", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "sync.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/Math\.random\s*\(/);
  });
});
