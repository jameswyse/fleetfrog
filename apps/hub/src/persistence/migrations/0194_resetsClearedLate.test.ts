import { randomUUID } from "node:crypto";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readResets } from "../../limits/limitResets.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const week = 7 * 24 * 60;
const began = DateTime.makeUnsafe("2026-06-05T00:00:00Z");
const ends = DateTime.add(began, { minutes: week });
const day = 24 * 60;
const after = (minutes: number) => minutes * 60_000;
const at = (minutes: number) => DateTime.formatIso(DateTime.add(began, { minutes }));

const upgrade = upgradedTestDatabase(
  "0194_resetsClearedLate",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    const insert = (fields: {
      account: string;
      tool?: string;
      name?: string;
      minutes?: number;
      kind: "early" | "scheduled";
      dueAt: number;
      lastReadAt: number;
      noticedAt: number;
    }) =>
      sql`insert into limit_resets ${sql.insert({
        id: randomUUID(),
        owner,
        tool: fields.tool ?? "antigravity",
        account: fields.account,
        name: fields.name ?? "Heron",
        minutes: fields.minutes ?? week,
        used_percent: 45,
        kind: fields.kind,
        due_at: at(fields.dueAt),
        last_read_at: at(fields.lastReadAt),
        noticed_at: at(fields.noticedAt),
      })}`;

    const early = (
      account: string,
      lastReadAt: number,
      fields: { tool?: string; minutes?: number } = {},
    ) =>
      insert({
        account,
        kind: "early",
        dueAt: fields.minutes ?? week,
        lastReadAt,
        noticedAt: lastReadAt + 10,
        ...fields,
      });

    const scheduled = (account: string, dueAt: number, noticedAt: number, name = "Heron") =>
      insert({ account, kind: "scheduled", dueAt, lastReadAt: dueAt - 5, noticedAt, name });

    yield* early("cleared-late", 137);
    yield* scheduled("cleared-late", week, week + 5);
    yield* early("early", 2870);
    yield* early("other-provider", 137, { tool: "codex" });
    yield* early("short", 1, { minutes: 300 });
    yield* early("recorded-when-due", 137);
    yield* scheduled("recorded-when-due", 0, 5);
    yield* early("recorded-a-week-before", 137);
    yield* scheduled("recorded-a-week-before", -week, 60);
    yield* early("recorded-days-before", 137);
    yield* scheduled("recorded-days-before", -3 * day, -3 * day + 5);
    yield* early("recorded-for-another-limit", 137);
    yield* scheduled("recorded-for-another-limit", 0, 5, "Egret");
  }),
);

test(
  "the upgrade records Antigravity resets cleared hours late as due when their period began, once each",
  liveEffect(() =>
    Effect.gen(function* () {
      const resets = yield* readResets(owner);

      assert.deepEqual(
        resets
          .map(({ account, kind, dueAt, noticedAt }) => ({
            account,
            kind,
            dueAt,
            noticedAfter: noticedAt.epochMilliseconds - began.epochMilliseconds,
          }))
          .toSorted(
            (left, right) =>
              left.account.localeCompare(right.account) || right.noticedAfter - left.noticedAfter,
          ),
        [
          {
            account: "cleared-late",
            kind: "scheduled",
            dueAt: ends,
            noticedAfter: after(week + 5),
          },
          { account: "cleared-late", kind: "scheduled", dueAt: began, noticedAfter: after(147) },
          { account: "early", kind: "early", dueAt: ends, noticedAfter: after(2880) },
          { account: "other-provider", kind: "early", dueAt: ends, noticedAfter: after(147) },
          {
            account: "recorded-a-week-before",
            kind: "scheduled",
            dueAt: began,
            noticedAfter: after(147),
          },
          {
            account: "recorded-a-week-before",
            kind: "scheduled",
            dueAt: DateTime.subtract(began, { minutes: week }),
            noticedAfter: after(60),
          },
          {
            account: "recorded-days-before",
            kind: "scheduled",
            dueAt: began,
            noticedAfter: after(147),
          },
          {
            account: "recorded-days-before",
            kind: "scheduled",
            dueAt: DateTime.subtract(began, { days: 3 }),
            noticedAfter: after(-3 * day + 5),
          },
          {
            account: "recorded-for-another-limit",
            kind: "scheduled",
            dueAt: began,
            noticedAfter: after(147),
          },
          {
            account: "recorded-for-another-limit",
            kind: "scheduled",
            dueAt: began,
            noticedAfter: after(5),
          },
          { account: "recorded-when-due", kind: "scheduled", dueAt: began, noticedAfter: after(5) },
          {
            account: "short",
            kind: "early",
            dueAt: DateTime.add(began, { minutes: 300 }),
            noticedAfter: after(11),
          },
        ],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
