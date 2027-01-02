import { randomUUID } from "node:crypto";

import { DateTime, Duration, Effect } from "effect";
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
const minutes = Duration.minutes;
const at = (after: number) => DateTime.formatIso(DateTime.add(began, { minutes: after }));

const upgrade = upgradedTestDatabase(
  "0194_resetsClearedLate",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;

    const record = (
      account: string,
      lastReadAt: number,
      fields: { tool?: string; minutes?: number } = {},
    ) =>
      sql`insert into limit_resets ${sql.insert({
        id: randomUUID(),
        owner,
        tool: fields.tool ?? "antigravity",
        account,
        name: "Heron",
        minutes: fields.minutes ?? week,
        used_percent: 45,
        kind: "early",
        due_at: at(fields.minutes ?? week),
        last_read_at: at(lastReadAt),
        noticed_at: at(lastReadAt + 10),
      })}`;

    yield* record("cleared-late", 137);
    yield* record("early", 2870);
    yield* record("other-provider", 137, { tool: "codex" });
    yield* record("short", 1, { minutes: 300 });
  }),
);

test(
  "the upgrade records Antigravity resets cleared hours late as due when their period began",
  liveEffect(() =>
    Effect.gen(function* () {
      const resets = yield* readResets(owner);

      assert.deepEqual(
        resets
          .map(({ account, kind, dueAt, noticedAt }) => ({
            account,
            kind,
            dueAt,
            noticedAfter: DateTime.distance(began, noticedAt),
          }))
          .toSorted((left, right) => left.account.localeCompare(right.account)),
        [
          { account: "cleared-late", kind: "scheduled", dueAt: began, noticedAfter: minutes(147) },
          { account: "early", kind: "early", dueAt: ends, noticedAfter: minutes(2880) },
          { account: "other-provider", kind: "early", dueAt: ends, noticedAfter: minutes(147) },
          {
            account: "short",
            kind: "early",
            dueAt: DateTime.add(began, { minutes: 300 }),
            noticedAfter: minutes(11),
          },
        ],
      );
    }).pipe(Effect.provide(upgrade)),
  ),
);
