import { randomUUID } from "node:crypto";

import { Array, DateTime, Duration, Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { LimitTool, LimitWindow, ResetKind } from "@fleetfrog/protocol/domain/limits";
import { limitWindowName } from "@fleetfrog/protocol/domain/limitWindowName";

import { JsonColumn } from "../persistence/database.ts";
import { ComparedReading, lastsADay, noticeResets, timeWobble } from "./noticeResets.ts";
import { planName } from "./planName.ts";

import type { MenuBarReading } from "@fleetfrog/protocol/agent/menuBar";
import type { PastReset } from "@fleetfrog/protocol/domain/limits";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const ReadingColumn = JsonColumn(ComparedReading);
const encodeReading = Schema.encodeSync(ReadingColumn);

const decodeKnown = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ reading: ReadingColumn })),
);

const LimitResetRecord = Schema.Struct({
  id: Schema.String,
  tool: LimitTool,
  account: Schema.String,
  plan: Schema.NullOr(Schema.String),
  name: LimitWindow.fields.name,
  minutes: LimitWindow.fields.minutes,
  usedPercent: LimitWindow.fields.usedPercent,
  kind: ResetKind,
  dueAt: Schema.NullOr(Schema.DateTimeUtcFromDate),
  lastReadAt: Schema.DateTimeUtcFromDate,
  noticedAt: Schema.DateTimeUtcFromDate,
});

const shownFor = Duration.days(90);

const decodeResets = Schema.decodeUnknownEffect(Schema.Array(LimitResetRecord));

export const recordResets = Effect.fnUntraced(function* ({
  owner,
  tool,
  account,
  askedAt,
  reading: reported,
}: {
  readonly owner: UserId;
  readonly tool: typeof LimitTool.Type;
  readonly account: string;
  readonly askedAt: DateTime.Utc | null;
  readonly reading: ComparedReading;
}) {
  const sql = yield* SqlClient.SqlClient;
  const reading = { ...reported, plan: planName(tool, reported.plan) };

  const [known] = yield* sql`select reading_json as reading from limit_readings
    where owner=${owner} and tool=${tool} and account=${account}`.pipe(Effect.flatMap(decodeKnown));

  if (
    known &&
    (DateTime.isLessThanOrEqualTo(reading.readAt, known.reading.readAt) ||
      (askedAt !== null && DateTime.isLessThan(askedAt, known.reading.readAt)))
  ) {
    return;
  }

  for (const reset of known ? noticeResets(known.reading, reading) : []) {
    if (reset.kind === "scheduled" && reset.dueAt !== null && reset.minutes !== null) {
      const sincePeriodBefore = DateTime.addDuration(
        DateTime.subtract(reset.dueAt, { minutes: reset.minutes }),
        timeWobble,
      );

      const recorded = yield* sql`select 1 from limit_resets
        where owner=${owner} and tool=${tool} and account=${account} and kind='scheduled'
          and name is not distinct from ${reset.name} and minutes=${reset.minutes}
          and due_at>${DateTime.formatIso(sincePeriodBefore)}
          and noticed_at>=${DateTime.formatIso(DateTime.subtractDuration(reset.dueAt, timeWobble))}
        limit 1`;

      if (recorded.length > 0) {
        continue;
      }
    }

    yield* sql`insert into limit_resets ${sql.insert({
      id: randomUUID(),
      owner,
      tool,
      account,
      plan: reset.plan,
      name: reset.name,
      minutes: reset.minutes,
      used_percent: reset.usedPercent,
      kind: reset.kind,
      due_at: reset.dueAt && DateTime.formatIso(reset.dueAt),
      last_read_at: DateTime.formatIso(reset.lastReadAt),
      noticed_at: DateTime.formatIso(reset.noticedAt),
    })}`;
  }

  yield* sql`insert into limit_readings ${sql.insert({
    owner,
    tool,
    account,
    reading_json: encodeReading(reading),
  })} on conflict (owner,tool,account) do update set reading_json=excluded.reading_json`;
});

export const readResets = Effect.fnUntraced(function* (
  owner: UserId,
  since: DateTime.Utc = DateTime.makeUnsafe(0),
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select id,tool,account,plan,name,minutes,used_percent as "usedPercent",kind,
      due_at as "dueAt",last_read_at as "lastReadAt",noticed_at as "noticedAt"
    from limit_resets where owner=${owner} and noticed_at>${DateTime.formatIso(since)}
    order by noticed_at desc,name nulls first,minutes,id`.pipe(Effect.flatMap(decodeResets));
});

export const readPastResets = Effect.fnUntraced(function* (owner: UserId, now: DateTime.Utc) {
  const recent = yield* readResets(owner, DateTime.subtractDuration(now, shownFor));

  return (tool: typeof LimitTool.Type, account: string) =>
    Object.values(
      Array.groupBy(
        recent.filter((reset) => reset.tool === tool && reset.account === account),
        ({ kind, dueAt, noticedAt }) =>
          JSON.stringify([noticedAt.epochMilliseconds, kind, dueAt?.epochMilliseconds]),
      ),
    ).map((resets): PastReset => ({
      ...Struct.pick(resets[0], ["kind", "dueAt", "lastReadAt", "noticedAt"]),
      limits: Array.map(resets, Struct.pick(["name", "minutes", "usedPercent"])),
    }));
});

type LimitName = Pick<LimitWindow, "name" | "minutes">;

const isSameLimit = (left: LimitName, right: LimitName) =>
  left.name === right.name && left.minutes === right.minutes;

const decodeLatest = Schema.decodeUnknownEffect(
  Schema.Array(
    LimitResetRecord.mapFields((fields) => ({
      ...Struct.pick(fields, ["id", "tool", "account", "name", "minutes", "kind", "noticedAt"]),
      reading: ReadingColumn,
    })),
  ),
);

export const readLatestResets = Effect.fnUntraced(function* (
  owner: UserId,
  now: DateTime.Utc,
  accounts: readonly { readonly tool: typeof LimitTool.Type; readonly account: string }[],
  enabledAt?: DateTime.Utc,
) {
  const sql = yield* SqlClient.SqlClient;
  const yesterday = DateTime.subtract(now, { days: 1 });
  const since = enabledAt ? DateTime.max(enabledAt, yesterday) : yesterday;

  const latest = yield* sql`select id,tool,account,name,minutes,kind,noticed_at as "noticedAt",
      reading_json as reading
    from limit_resets join limit_readings using (owner,tool,account)
    where owner=${owner} and noticed_at>${DateTime.formatIso(since)}
    order by noticed_at,name nulls first,minutes,id`.pipe(Effect.flatMap(decodeLatest));

  const together = Array.groupBy(latest.filter(lastsADay), ({ tool, account, noticedAt }) =>
    JSON.stringify([tool, account, noticedAt]),
  );

  return Object.values(together).map(
    (resets): MenuBarReading["resets"][number] & { expiresAt: DateTime.Utc } => {
      const [{ id, tool, account, kind, reading, noticedAt }] = resets;
      const provider = accounts.filter((item) => item.tool === tool);
      const position = provider.findIndex((item) => item.account === account);
      const limits = reading.windows.filter(lastsADay);
      const isReset = (limit: LimitName) => resets.some((reset) => isSameLimit(reset, limit));

      const upcoming = limits
        .filter(isReset)
        .flatMap(({ resetsAt }) => resetsAt ?? [])
        .filter((at) => DateTime.isGreaterThan(at, now));

      return {
        expiresAt: DateTime.add(noticedAt, { days: 1 }),
        id,
        tool,
        ...(provider.length > 1 && position >= 0 && { accountNumber: position + 1 }),
        kind: resets.every((reset) => reset.kind === kind) ? kind : "unknown",
        limits: Array.map(resets, (reset) => reset.name ?? limitWindowName(reset)),
        everyLimit: limits.every(isReset),
        nextResetAt: Array.isReadonlyArrayNonEmpty(upcoming)
          ? Array.min(upcoming, DateTime.Order)
          : null,
      };
    },
  );
});
