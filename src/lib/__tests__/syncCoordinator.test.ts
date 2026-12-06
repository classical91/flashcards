import { describe, expect, it, vi } from "vitest";
import type { SaveOutcome } from "../sync";
import { createSyncCoordinator } from "../syncCoordinator";

type Call = { key: string; snapshot: string; revision: number | null };

/** A fake cloud whose responses the test releases by hand, in any order. */
const createControlledCloud = () => {
  const calls: Call[] = [];
  const pending: Array<(outcome: SaveOutcome) => void> = [];
  const save = vi.fn((key: string, snapshot: string, revision: number | null) => {
    calls.push({ key, snapshot, revision });
    return new Promise<SaveOutcome>((resolve) => pending.push(resolve));
  });
  const respond = async (outcome: SaveOutcome) => {
    pending.shift()?.(outcome);
    // Let the coordinator's continuation (and any queued save) run.
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { calls, save, respond };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createSyncCoordinator", () => {
  it("sends revision 0 for a library it has not loaded, never an unconditional write", async () => {
    const cloud = createControlledCloud();
    const coordinator = createSyncCoordinator(cloud.save);
    const token = coordinator.connect("fc_a");

    const result = coordinator.save(token, () => "local", vi.fn());
    await flush();
    expect(cloud.calls[0].revision).toBe(0);
    await cloud.respond({ conflict: false, revision: 1 });
    await expect(result).resolves.toBe("saved");
    expect(coordinator.revisionFor("fc_a")).toBe(1);
  });

  it("runs overlapping saves one at a time, each with the latest revision and state", async () => {
    const cloud = createControlledCloud();
    const coordinator = createSyncCoordinator(cloud.save);
    const token = coordinator.connect("fc_a");
    coordinator.setRevision("fc_a", 4);
    let state = "first";

    const first = coordinator.save(token, () => state, vi.fn());
    state = "second";
    const second = coordinator.save(token, () => state, vi.fn());
    await flush();

    // The second save has not been sent while the first is in flight.
    expect(cloud.calls).toHaveLength(1);
    expect(cloud.calls[0].revision).toBe(4);

    await cloud.respond({ conflict: false, revision: 5 });
    expect(cloud.calls).toHaveLength(2);
    expect(cloud.calls[1]).toEqual({ key: "fc_a", snapshot: "second", revision: 5 });

    await cloud.respond({ conflict: false, revision: 6 });
    await expect(first).resolves.toBe("saved");
    await expect(second).resolves.toBe("saved");
    expect(coordinator.revisionFor("fc_a")).toBe(6);
  });

  it("drops a response that arrives after switching to another library", async () => {
    const cloud = createControlledCloud();
    const coordinator = createSyncCoordinator(cloud.save);
    const onConflict = vi.fn();
    const oldToken = coordinator.connect("fc_old");
    coordinator.setRevision("fc_old", 2);

    const result = coordinator.save(oldToken, () => "local", onConflict);
    await flush();
    coordinator.connect("fc_new");

    // The old library answers with a conflict carrying ITS snapshot.
    await cloud.respond({ conflict: true, current: { snapshot: { from: "old" }, revision: 9 } });

    await expect(result).resolves.toBe("stale");
    expect(onConflict).not.toHaveBeenCalled();
    // Neither library's revision was touched by the stale answer.
    expect(coordinator.revisionFor("fc_old")).toBe(2);
    expect(coordinator.revisionFor("fc_new")).toBe(0);
  });

  it("does not send a queued save for a connection that has since been replaced", async () => {
    const cloud = createControlledCloud();
    const coordinator = createSyncCoordinator(cloud.save);
    const token = coordinator.connect("fc_a");

    coordinator.save(token, () => "one", vi.fn());
    const queued = coordinator.save(token, () => "two", vi.fn());
    await flush();
    coordinator.disconnect();
    await cloud.respond({ conflict: false, revision: 1 });

    await expect(queued).resolves.toBe("stale");
    expect(cloud.calls).toHaveLength(1);
  });

  it("keeps revisions separate per library key", () => {
    const coordinator = createSyncCoordinator(vi.fn());
    coordinator.setRevision("fc_a", 7);
    coordinator.connect("fc_b");
    expect(coordinator.revisionFor("fc_b")).toBe(0);
    expect(coordinator.revisionFor("fc_a")).toBe(7);
  });

  it("hands a conflict's snapshot to the merge and adopts its revision", async () => {
    const cloud = createControlledCloud();
    const coordinator = createSyncCoordinator(cloud.save);
    const onConflict = vi.fn();
    const token = coordinator.connect("fc_a");
    coordinator.setRevision("fc_a", 1);

    const result = coordinator.save(token, () => "local", onConflict);
    await flush();
    await cloud.respond({ conflict: true, current: { snapshot: { remote: true }, revision: 3 } });

    await expect(result).resolves.toBe("merged");
    expect(onConflict).toHaveBeenCalledWith({ remote: true });
    expect(coordinator.revisionFor("fc_a")).toBe(3);
  });

  it("recreates a library that vanished, at revision 0", async () => {
    const cloud = createControlledCloud();
    const coordinator = createSyncCoordinator(cloud.save);
    const token = coordinator.connect("fc_a");
    coordinator.setRevision("fc_a", 5);

    const result = coordinator.save(token, () => "local", vi.fn());
    await flush();
    await cloud.respond({ conflict: true, current: null });
    expect(cloud.calls[1].revision).toBe(0);
    await cloud.respond({ conflict: false, revision: 1 });

    await expect(result).resolves.toBe("saved");
  });

  it("reports a failed save without blocking the next one", async () => {
    const save = vi
      .fn<(key: string, snapshot: string, revision: number | null) => Promise<SaveOutcome>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ conflict: false, revision: 1 });
    const coordinator = createSyncCoordinator(save);
    const token = coordinator.connect("fc_a");

    await expect(coordinator.save(token, () => "a", vi.fn())).rejects.toThrow("offline");
    await expect(coordinator.save(token, () => "b", vi.fn())).resolves.toBe("saved");
  });
});
