import { DateTime, Duration } from "effect";
import { assert, test } from "ubqtest";

import { AlertId } from "@fleetfrog/protocol/domain/alert";

import { clear, easing, unknown } from "./alertAnswer.ts";
import { alertChanges } from "./alertChanges.ts";
import { testAnswer } from "./testAlerts.ts";

import type { AlertTurnedOff } from "@fleetfrog/protocol/domain/alert";

import type { AlertAnswer } from "./alertAnswer.ts";
import type { AlertChanges, OpenAlert } from "./alertChanges.ts";

const start = DateTime.makeUnsafe("2026-09-01T00:00:00Z");
const minutes = (count: number) => DateTime.add(start, { minutes: count });

const press = { condition: "integration-not-working", subject: "press" } as const;

const open: OpenAlert = {
  ...press,
  id: AlertId.make("aaaaaaaa-0000-4000-8000-000000000000"),
  level: "critical",
  title: "press isn't working",
  detail: "Every read failed",
  fixPath: "/settings",
  startedAt: start,
  dismissed: false,
  machineId: null,
};

const nothing: AlertChanges["pending"] = new Map();

const check = (
  answers: ReadonlyArray<AlertAnswer>,
  {
    minute = 0,
    pending = nothing,
    alerts = [],
  }: {
    readonly minute?: number;
    readonly pending?: AlertChanges["pending"];
    readonly alerts?: ReadonlyArray<OpenAlert>;
  } = {},
) => alertChanges(answers, { open: alerts, pending, now: minutes(minute) });

const slow = testAnswer("press", { after: Duration.minutes(5) });

test("a condition starts an alert once it has held long enough, from when it was first seen", () => {
  const first = check([slow]);
  assert.deepEqual(first.started, []);

  const early = check([slow], { minute: 4, pending: first.pending });
  assert.deepEqual(early.started, []);

  const [started, ...others] = check([slow], { minute: 5, pending: early.pending }).started;
  assert.deepEqual(others, []);
  assert.deepEqual(started?.startedAt, start);
});

test("a condition that clears before its delay starts counting again", () => {
  const { pending } = check([slow]);
  const cleared = check([clear(press)], { minute: 3, pending });
  const again = check([slow], { minute: 4, pending: cleared.pending });
  assert.deepEqual(check([slow], { minute: 6, pending: again.pending }).started, []);
  assert.equal(check([slow], { minute: 9, pending: again.pending }).started.length, 1);
});

test("a condition that knows when it began uses that time, but never one in the future", () => {
  const since = (at: DateTime.Utc) => check([{ ...slow, since: at }], { minute: 5 }).started;
  assert.deepEqual(since(minutes(-60))[0]?.startedAt, minutes(-60));
  assert.deepEqual(since(minutes(1)), []);

  const immediate = check([testAnswer("press", { since: minutes(60) })], { minute: 5 });
  assert.deepEqual(immediate.started[0]?.startedAt, minutes(5));
});

test("an open alert stays through an unknown answer and ends when its condition clears or its subject goes", () => {
  const alerts = [open];
  const { id } = open;

  assert.deepEqual(check([unknown(press)], { alerts }).ended, []);
  assert.deepEqual(check([slow], { alerts }).started, []);
  assert.deepEqual(check([clear(press)], { alerts }).ended, [{ id, because: "cleared" }]);
  assert.deepEqual(check([], { alerts }).ended, [{ id, because: "removed" }]);
});

test("a condition has to be seen at every check until it starts, so an unknown answer counts from the beginning", () => {
  const { pending } = check([slow]);
  const unsure = check([unknown(press)], { minute: 3, pending });
  const again = check([slow], { minute: 5, pending: unsure.pending });
  assert.deepEqual(again.started, []);
  assert.equal(check([slow], { minute: 10, pending: again.pending }).started.length, 1);
});

test("two answers about the same subject are one alert, and the more serious one counts", () => {
  assert.equal(check([testAnswer("press"), testAnswer("press")]).started.length, 1);
  assert.equal(check([clear(press), testAnswer("press")]).started.length, 1);
  assert.deepEqual(check([testAnswer("press"), clear(press)], { alerts: [open] }).ended, []);
  assert.deepEqual(check([clear(press), unknown(press)], { alerts: [open] }).ended, []);
});

test("a condition that is easing keeps its open alert up to date, and never starts one", () => {
  const { title, fixPath, machineId } = open;
  const answer = easing(press, { title, detail: "Slower", fixPath, machineId });

  const kept = check([answer], { alerts: [open] });
  assert.deepEqual(kept.ended, []);
  assert.deepEqual(kept.reworded, [{ id: open.id, title, detail: "Slower", fixPath, machineId }]);

  const quiet = check([answer], { minute: 9 });
  assert.deepEqual([quiet.started.length, quiet.pending.size], [0, 0]);
});

test("an alert that's turned off never starts, for one subject or for all of them", () => {
  const { condition } = press;
  const answers = [testAnswer("press"), testAnswer("mill")];
  const off = { condition, title: null, machineId: null };

  const startedWith = (turnedOff: ReadonlyArray<AlertTurnedOff>) =>
    alertChanges(answers, { open: [], turnedOff, pending: new Map(), now: minutes(0) }).started.map(
      ({ subject }) => subject,
    );

  assert.deepEqual(startedWith([{ ...off, subject: "press" }]), ["mill"]);
  assert.deepEqual(startedWith([off]), []);
  assert.deepEqual(startedWith([{ ...off, condition: "backup-failed" }]), ["press", "mill"]);
});

test("an open alert is reworded only when its wording changes", () => {
  const same = check([testAnswer("press")], { alerts: [open] });
  assert.deepEqual(same.reworded, []);

  const changed = check([testAnswer("press", { detail: "Refused" })], { alerts: [open] });

  assert.deepEqual(changed.reworded, [
    { id: open.id, title: open.title, detail: "Refused", fixPath: "/settings", machineId: null },
  ]);
});
