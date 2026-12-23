import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { openSession } from "../../history/openSession.ts";
import { conversationTotals } from "../../usage/sessionTotals.ts";
import { UsageCounter } from "../../usage/usageCounter.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const codex = randomUUID();
const claude = randomUUID();
const native = randomUUID();

const upgrade = upgradedTestDatabase(
  "0032_sessionTools",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into history_sessions(owner,session,machine,events,target,chain,counted_chain,claude_session)
      values (${owner},${codex},'shed',1,1,'a','a',null),(${owner},${claude},'shed',2,2,'b','b',${native})`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,details) values
      (${owner},${claude},0,'usage','{"kind":"usage","at":"2026-06-03T10:00:00Z","turn":null,"model":"claude-opus-5-6","last":null,"total":null,"request":"one","claude":{"message":"one","uncached":1000000,"cached":0,"cacheWrite":0,"output":0,"reasoning":null}}'),
      (${owner},${claude},1,'usage','{"kind":"usage","at":"2026-06-03T10:00:01Z","turn":null,"model":"claude-opus-5-6","last":null,"total":null,"request":"two","claude":{"message":"two","uncached":null,"cached":null,"cacheWrite":null,"output":null,"reasoning":null}}')`;
    yield* sql`insert into history_usage(owner,session,start,model,input,cache_read,cache_write,output)
      values (${owner},${claude},'2026-06-03T10:00:00Z','claude-opus-5-6',1000000,0,0,0)`;
  }),
);

test(
  "an upgrade keeps native session IDs and recounts earlier sessions with incomplete usage",
  liveEffect(() =>
    Effect.gen(function* () {
      const reader = { owner, projects: "all" } as const;
      assert.match(yield* openSession(reader, SessionId.make(codex)), {
        tool: "codex",
        nativeSession: codex,
      });
      assert.match(yield* openSession(reader, SessionId.make(claude)), {
        tool: "claude-code",
        nativeSession: native,
      });

      yield* UsageCounter.use(({ countStale }) => countStale).pipe(
        Effect.provide(UsageCounter.layer),
      );
      const { cost } = yield* conversationTotals(reader, SessionId.make(claude));
      assert.deepEqual(cost, { known: 4, complete: false });
    }).pipe(Effect.provide(upgrade)),
  ),
);
