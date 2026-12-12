import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isPersistenceFailing,
  safeGetItem,
  safeSetItem,
  subscribePersistenceHealth,
} from "../storage";

// FC-006: a failed localStorage write used to be swallowed, and the debounced
// persist hook then treated the value as saved.

const installStorage = (storage: Partial<Storage>) => {
  vi.stubGlobal("window", { localStorage: storage });
};

afterEach(() => {
  // Leave the module's health state clean for the next test.
  installStorage({ setItem: () => {} });
  safeSetItem("a", "x");
  safeSetItem("b", "x");
  vi.unstubAllGlobals();
});

describe("persistence health", () => {
  it("reports a failed write and notifies subscribers", () => {
    installStorage({
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
    });
    const listener = vi.fn();
    const unsubscribe = subscribePersistenceHealth(listener);

    expect(safeSetItem("a", "value")).toBe(false);
    expect(isPersistenceFailing()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    // A second failure does not re-notify: the state did not change.
    safeSetItem("b", "value");
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("clears once every failing key has been written successfully", () => {
    let full = true;
    installStorage({
      setItem: () => {
        if (full) throw new DOMException("full", "QuotaExceededError");
      },
    });

    safeSetItem("a", "value");
    safeSetItem("b", "value");
    full = false;

    expect(safeSetItem("a", "value")).toBe(true);
    expect(isPersistenceFailing()).toBe(true);
    expect(safeSetItem("b", "value")).toBe(true);
    expect(isPersistenceFailing()).toBe(false);
  });

  it("reads back what is stored", () => {
    // It once called itself instead of localStorage: the stack overflow was
    // caught as "blocked storage", so every load came back empty and the app
    // started from the starter decks on every visit.
    installStorage({ getItem: (key: string) => (key === "saved" ? "value" : null) });
    expect(safeGetItem("saved")).toBe("value");
    expect(safeGetItem("missing")).toBeNull();
  });

  it("reads blocked storage as empty instead of throwing", () => {
    installStorage({
      getItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    expect(safeGetItem("anything")).toBeNull();
  });
});
