import { DateTime } from "effect";

import { isTurnedOff } from "@fleetfrog/protocol/domain/alert";

import type { ActiveAlert, AlertId, AlertTurnedOff } from "@fleetfrog/protocol/domain/alert";

import type { AlertAnswer, AlertWording, HoldingAnswer } from "./alertAnswer.ts";

export type OpenAlert = Omit<ActiveAlert, "path">;

export interface AlertChanges {
  readonly started: ReadonlyArray<HoldingAnswer & { readonly startedAt: DateTime.Utc }>;
  readonly reworded: ReadonlyArray<AlertWording & { readonly id: AlertId }>;
  readonly ended: ReadonlyArray<{
    readonly id: AlertId;
    readonly because: "cleared" | "removed";
  }>;
  readonly pending: ReadonlyMap<string, DateTime.Utc>;
}

const keyOf = ({ condition, subject }: { readonly condition: string; readonly subject: string }) =>
  JSON.stringify([condition, subject]);

const seriousness = { clear: 0, unknown: 1, easing: 2, holds: 3 } as const satisfies Record<
  AlertAnswer["state"],
  number
>;

const sameWording = (left: AlertWording, right: AlertWording) =>
  left.title === right.title &&
  left.detail === right.detail &&
  left.fixPath === right.fixPath &&
  left.machineId === right.machineId;

export function alertChanges(
  answers: ReadonlyArray<AlertAnswer>,
  {
    open,
    turnedOff = [],
    pending,
    now,
  }: {
    readonly open: ReadonlyArray<OpenAlert>;
    readonly turnedOff?: ReadonlyArray<AlertTurnedOff>;
    readonly pending: AlertChanges["pending"];
    readonly now: DateTime.Utc;
  },
): AlertChanges {
  const openByKey = new Map(open.map((alert) => [keyOf(alert), alert]));
  const answerByKey = new Map<string, AlertAnswer>();
  const started: Array<AlertChanges["started"][number]> = [];
  const reworded: Array<AlertChanges["reworded"][number]> = [];
  const ended: Array<AlertChanges["ended"][number]> = [];
  const stillPending = new Map<string, DateTime.Utc>();

  const isOn = ({ condition, subject }: AlertAnswer) =>
    !isTurnedOff(turnedOff, { condition }) && !isTurnedOff(turnedOff, { condition, subject });

  for (const answer of answers.filter(isOn)) {
    const key = keyOf(answer);
    const other = answerByKey.get(key);

    if (other === undefined || seriousness[answer.state] > seriousness[other.state]) {
      answerByKey.set(key, answer);
    }
  }

  for (const [key, answer] of answerByKey) {
    const current = openByKey.get(key);

    if (answer.state === "clear" || answer.state === "unknown") {
      if (answer.state === "clear" && current !== undefined) {
        ended.push({ id: current.id, because: "cleared" });
      }

      continue;
    }

    if (current !== undefined) {
      if (!sameWording(current, answer)) {
        const { title, detail, fixPath, machineId } = answer;
        reworded.push({ id: current.id, title, detail, fixPath, machineId });
      }

      continue;
    }

    if (answer.state === "easing") {
      continue;
    }

    const startedAt = DateTime.min(answer.since ?? pending.get(key) ?? now, now);

    if (DateTime.isLessThanOrEqualTo(DateTime.addDuration(startedAt, answer.after), now)) {
      started.push({ ...answer, startedAt });
    } else {
      stillPending.set(key, startedAt);
    }
  }

  for (const [key, { id }] of openByKey) {
    if (!answerByKey.has(key)) {
      ended.push({ id, because: "removed" });
    }
  }

  return { started, reworded, ended, pending: stillPending };
}
