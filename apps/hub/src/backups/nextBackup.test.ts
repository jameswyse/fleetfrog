import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { nextBackup } from "./nextBackup.ts";

import type { BackupSchedule } from "@fleetfrog/protocol/domain/backup";

const at = (time: string) => DateTime.makeUnsafe(time);
const schedule: BackupSchedule = { every: "day", hour: 3, timeZone: "Australia/Brisbane" };

const run = (startedAt: string, outcome: "finished" | "failed", endedAt = startedAt) => ({
  key: startedAt,
  startedAt: at(startedAt),
  endedAt: at(endedAt),
  bytes: outcome === "finished" ? 1 : null,
  failure: outcome === "failed" ? "The bucket is full." : null,
  mayHaveUpload: false,
});

const next = (now: string, ...runs: ReadonlyArray<ReturnType<typeof run>>) =>
  DateTime.formatIso(nextBackup(schedule, runs, at(now)));

const isDue = (now: string, ...runs: ReadonlyArray<ReturnType<typeof run>>) =>
  DateTime.isLessThanOrEqualTo(nextBackup(schedule, runs, at(now)), at(now));

const inSydney = (now: string, startedAt: string) =>
  DateTime.formatIso(
    nextBackup(
      { every: "day", hour: 2, timeZone: "Australia/Sydney" },
      [run(startedAt, "finished")],
      at(now),
    ),
  );

const yesterday = run("2026-12-22T17:00:00Z", "finished");
const today = run("2026-12-23T17:00:05Z", "finished");

test("a backup runs once at the chosen hour each day", () => {
  assert.equal(next("2026-12-23T16:59:00Z", yesterday), "2026-12-23T17:00:00.000Z");
  assert(isDue("2026-12-23T17:00:00Z", yesterday));
  assert.equal(next("2026-12-23T18:00:00Z", today, yesterday), "2026-12-24T17:00:00.000Z");
});

test("a hub that was off at the chosen hour backs up when it starts", () => {
  assert(isDue("2026-12-24T09:00:00Z", yesterday));
  assert(isDue("2026-12-24T09:00:00Z"));
});

test("a failed backup runs again an hour later, up to three times each day", () => {
  const first = run("2026-12-23T17:00:05Z", "failed", "2026-12-23T17:20:00Z");
  const second = run("2026-12-23T18:20:05Z", "failed", "2026-12-23T18:30:00Z");
  const third = run("2026-12-23T19:30:05Z", "failed", "2026-12-23T19:40:00Z");

  assert.equal(next("2026-12-23T17:30:00Z", first, yesterday), "2026-12-23T18:20:00.000Z");
  assert.equal(next("2026-12-23T18:40:00Z", second, first), "2026-12-23T19:30:00.000Z");
  assert.equal(next("2026-12-23T19:50:00Z", third, second, first), "2026-12-24T17:00:00.000Z");
  assert(isDue("2026-12-24T17:00:00Z", third, second, first));
});

test("a run dated ahead of the hub's clock doesn't hold up the next backup", () => {
  const ahead = run("2027-02-01T17:00:00Z", "finished");

  assert(isDue("2026-12-23T18:00:00Z", ahead, yesterday));
  assert.equal(next("2026-12-23T18:00:00Z", ahead, today), "2026-12-24T17:00:00.000Z");
});

test("the chosen hour follows daylight saving, even on the day the clocks skip it", () => {
  assert.equal(
    inSydney("2026-10-02T17:00:00Z", "2026-10-02T16:00:01Z"),
    "2026-10-03T16:00:00.000Z",
  );
  assert.equal(
    inSydney("2026-10-03T17:00:00Z", "2026-10-03T16:00:01Z"),
    "2026-10-04T15:00:00.000Z",
  );
  assert.equal(
    inSydney("2026-04-04T17:00:00Z", "2026-04-04T16:00:01Z"),
    "2026-04-05T16:00:00.000Z",
  );
});

test("an hour that happens twice as the clocks go back has one backup", () => {
  const startedAt = "2026-04-04T15:00:01Z";

  for (const now of ["2026-04-04T15:30:00Z", "2026-04-04T16:30:00Z", "2026-04-05T03:00:00Z"]) {
    assert.equal(inSydney(now, startedAt), "2026-04-05T16:00:00.000Z");
  }
});

const runTimes = (every: BackupSchedule["every"], from: string, count: number) => {
  const times: string[] = [];
  let latest = from;

  while (times.length < count) {
    const finished = run(latest, "finished");
    latest = DateTime.formatIso(nextBackup({ ...schedule, every }, [finished], at(latest)));
    times.push(latest);
  }

  return times;
};

test("backups several times a day are evenly spaced around the chosen hour", () => {
  assert.deepEqual(runTimes("6 hours", "2026-12-23T17:00:00Z", 5), [
    "2026-12-23T23:00:00.000Z",
    "2026-12-24T05:00:00.000Z",
    "2026-12-24T11:00:00.000Z",
    "2026-12-24T17:00:00.000Z",
    "2026-12-24T23:00:00.000Z",
  ]);

  assert.deepEqual(runTimes("12 hours", "2026-12-23T17:00:00Z", 2), [
    "2026-12-24T05:00:00.000Z",
    "2026-12-24T17:00:00.000Z",
  ]);
});

test("a weekly backup has a next time while the clocks skip midnight a week later", () => {
  const nuuk: BackupSchedule = { every: "Saturday", hour: 20, timeZone: "America/Nuuk" };

  assert.equal(
    DateTime.formatIso(nextBackup(nuuk, [], at("2026-03-22T01:30:00Z"))),
    "2026-03-21T22:00:00.000Z",
  );
  assert.equal(
    DateTime.formatIso(
      nextBackup(nuuk, [run("2026-03-21T22:00:01Z", "finished")], at("2026-03-22T01:30:00Z")),
    ),
    "2026-03-28T22:00:00.000Z",
  );
});

test("a weekly backup runs on its day in the chosen time zone", () => {
  assert.deepEqual(runTimes("Sunday", "2026-12-23T17:00:00Z", 2), [
    "2026-12-26T17:00:00.000Z",
    "2027-01-02T17:00:00.000Z",
  ]);

  assert.deepEqual(runTimes("Thursday", "2026-12-23T17:00:00Z", 1), ["2026-12-30T17:00:00.000Z"]);
});
