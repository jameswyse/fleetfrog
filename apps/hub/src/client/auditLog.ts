import { DateTime, Effect, Option, Schema, Struct } from "effect";

import { InvalidAction, type ActionsQuery } from "@fleetfrog/protocol/dashboard/clientActions";
import { activityPageSize } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  ActivityPage,
  everyActivity,
  type ActivityEntry,
} from "@fleetfrog/protocol/domain/activity";

import type { ActivityStore } from "../activity/activityStore.ts";
import type { Grant } from "../approvals/approvalRequests.ts";

export type AuditQuery = Omit<typeof ActionsQuery.Type, "area" | "target" | "cleanOnly">;

const limited =
  "Only Git and machine entries are visible. To see the full log, use an admin's client with access to settings, sessions, repos and machines across all projects.";

function limitedActivity({ entries, hasMore }: ActivityPage): ActivityPage {
  return {
    entries: entries.map((entry) =>
      entry._tag === "Batch"
        ? { ...entry, batch: Struct.omit(entry.batch, ["clientLabel"]) }
        : { ...entry, detail: null },
    ),
    hasMore,
  };
}

const encodeActivity = Schema.encodeEffect(
  Schema.toCodecJson(
    Schema.Struct({
      ...ActivityPage.fields,
      partial: Schema.Boolean,
      next: Schema.optionalKey(Schema.String),
    }),
  ),
);

const at = (entry: ActivityEntry) =>
  DateTime.formatIso(entry._tag === "Batch" ? entry.batch.requestedAt : entry.at);

const pageStart = Effect.fnUntraced(function* (before?: string) {
  if (before === undefined) {
    return { skipBatches: 0, skipEvents: 0 };
  }

  const [stamp, batches = "0", events = "0", extra] = before.split("/");
  const parsed = Schema.decodeUnknownOption(Schema.DateTimeUtcFromString)(stamp);
  const skipBatches = Number(batches);
  const skipEvents = Number(events);

  if (
    extra !== undefined ||
    Option.isNone(parsed) ||
    ![skipBatches, skipEvents].every((n) => Number.isSafeInteger(n) && n >= 0)
  ) {
    return yield* new InvalidAction({
      reason: "Give before an ISO timestamp or the next value from the previous page.",
    });
  }

  return { before: parsed.value, skipBatches, skipEvents };
});

export const readLog = Effect.fnUntraced(function* (
  activity: typeof ActivityStore.Service,
  caller: Grant,
  { limit, before, ...filters }: AuditQuery,
  fullLog: boolean,
  checkBatch: string,
) {
  const filter = { ...everyActivity, ...filters };

  if (!fullLog && filter.kinds.some((kind) => kind !== "Git" && kind !== "Machines")) {
    return yield* new InvalidAction({ reason: limited });
  }

  const start = yield* pageStart(before);

  const current = yield* activity.activity({
    reader: { role: caller.role, userId: caller.owner },
    filter: fullLog || filter.kinds.length ? filter : { ...filter, kinds: ["Git", "Machines"] },
    limit: limit ?? activityPageSize,
    ...start,
  });

  const oldest = current.entries.at(-1);
  let next: string | undefined;

  if (current.hasMore && oldest) {
    const stamp = at(oldest);
    const same = start.before && DateTime.formatIso(start.before) === stamp;
    let batches = same ? start.skipBatches : 0;
    let events = same ? start.skipEvents : 0;

    for (const entry of current.entries) {
      if (at(entry) === stamp) {
        if (entry._tag === "Batch") {
          batches++;
        } else {
          events++;
        }
      }
    }

    next = `${stamp}/${batches}/${events}`;
  }

  return {
    current: yield* encodeActivity({
      ...(fullLog ? current : limitedActivity(current)),
      partial: !fullLog,
      ...(next && { next }),
    }),
    help:
      (fullLog ? "Audit log." : limited) +
      " Pass next as before with the same filters, or give an inclusive ISO timestamp. " +
      checkBatch,
  };
});
