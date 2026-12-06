import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toDateKey } from "../dailyCard";
import { isCanonicalDateKey } from "../../../server-daily-card.mjs";

// Main Hub's Daily Dashboard asks for the Card of the Day in Vancouver time —
// its server pins TZ to America/Vancouver and formats the day exactly as
// toDateKey does. A Flashcards tab in Vancouver must land on the same day key
// at the same instant, or the two would ask the server about different days.
// Node re-reads TZ when it changes, which is how Main Hub sets it too.

const previousTz = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "America/Vancouver";
});

afterAll(() => {
  if (previousTz === undefined) delete process.env.TZ;
  else process.env.TZ = previousTz;
});

/** Vancouver's UTC offset at `instant`, in minutes, from Intl's zone data. */
const vancouverOffsetMinutes = (instant: number) => {
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Vancouver",
    timeZoneName: "longOffset",
  })
    .formatToParts(new Date(instant))
    .find((part) => part.type === "timeZoneName")?.value;
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name ?? "");
  if (!match) throw new Error(`Unexpected offset name: ${name}`);
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "-" ? -minutes : minutes;
};

/**
 * The instant Vancouver's clocks read 00:00 on `dateKey`. Vancouver's changes
 * happen at 02:00, so midnight always exists exactly once; two passes settle
 * on the offset in force at midnight even when it differs from the one at
 * UTC midnight.
 */
const vancouverMidnight = (dateKey: string) => {
  const [year, month, day] = dateKey.split("-").map(Number);
  const wallClock = Date.UTC(year, month - 1, day);
  let instant = wallClock - vancouverOffsetMinutes(wallClock) * 60_000;
  instant = wallClock - vancouverOffsetMinutes(instant) * 60_000;
  return new Date(instant);
};

describe("Card of the Day dates in Vancouver", () => {
  it("turns over at Vancouver's midnight, not UTC's", () => {
    // 23:59 PDT on Oct 19 is already 06:59 UTC on Oct 20.
    expect(toDateKey(new Date("2026-10-20T06:59:00Z"))).toBe("2026-10-19");
    expect(toDateKey(new Date("2026-10-20T07:00:00Z"))).toBe("2026-10-20");
  });

  it("keeps the right day across the spring-forward change", () => {
    // Clocks jump 02:00 -> 03:00 PST->PDT on 2026-03-08; midnight is UTC-8
    // before it and the next midnight is UTC-7.
    expect(toDateKey(new Date("2026-03-08T07:59:00Z"))).toBe("2026-03-07");
    expect(toDateKey(new Date("2026-03-08T08:00:00Z"))).toBe("2026-03-08");
    expect(toDateKey(new Date("2026-03-09T06:59:00Z"))).toBe("2026-03-08");
    expect(toDateKey(new Date("2026-03-09T07:00:00Z"))).toBe("2026-03-09");
  });

  it("keeps the right day across the November 2026 change, whatever the tz data says", () => {
    // Older tz data falls back PDT->PST (UTC-7 -> UTC-8) at 02:00 on
    // 2026-11-01, a 25-hour day. tz 2026e and later keep British Columbia on
    // UTC-7 all year from then on, so there is no change at all. Either way the
    // key must follow Vancouver's own midnights, so read where those fall from
    // the runtime's zone data instead of hard-coding UTC instants.
    for (const [day, previousDay] of [
      ["2026-10-31", "2026-10-30"],
      ["2026-11-01", "2026-10-31"],
      ["2026-11-02", "2026-11-01"],
      ["2026-11-03", "2026-11-02"],
      ["2027-03-14", "2027-03-13"],
      ["2027-03-15", "2027-03-14"],
    ]) {
      const midnight = vancouverMidnight(day);
      const lastMinuteBefore = new Date(midnight.getTime() - 60_000);

      expect(toDateKey(lastMinuteBefore)).toBe(previousDay);
      expect(toDateKey(midnight)).toBe(day);
      // Vancouver is behind UTC year-round, so its last minute of a day is
      // already the next day in UTC. Without this, a toDateKey that used UTC
      // would pass the two checks above.
      expect(lastMinuteBefore.toISOString().slice(0, 10)).toBe(day);
    }
  });

  it("always asks about a day the server keeps a canonical pick for", () => {
    for (const instant of [
      "2026-03-08T07:59:00Z",
      "2026-03-09T07:00:00Z",
      "2026-11-01T06:59:00Z",
      "2026-11-02T07:59:00Z",
      "2026-10-20T06:59:00Z",
    ]) {
      const now = new Date(instant);
      expect(isCanonicalDateKey(toDateKey(now), now)).toBe(true);
    }
  });
});
