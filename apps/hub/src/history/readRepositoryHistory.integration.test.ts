import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { CurrentViewer } from "@fleetfrog/protocol/dashboard/rpcs";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { readRepositoryHistory } from "./readRepositoryHistory.ts";

test(
  "repository history keeps each signed-in user's sessions private, even without checkouts",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const owner = UserId.make(randomUUID());
      const other = UserId.make(randomUUID());
      const machine = randomUUID();
      const latest = SessionId.make(randomUUID());
      const repository = RepositoryKey.make("root:abc");
      yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'viewer@example.test','Viewer','user',now()),
             (${other},'other@example.test','Other','admin',now())`;
      yield* sql`insert into history_sessions(owner,session,machine,repository,active_at,title,chain,counted_chain)
      values (${owner},${latest},${machine},'root:abc','2026-06-05','Latest','',''),
        (${owner},${randomUUID()},${machine},'root:abc','2026-06-04','Older','',''),
        (${owner},${randomUUID()},${machine},null,'2026-06-06','Unrelated','',''),
        (${other},${randomUUID()},${machine},'root:abc','2026-06-07','Private','','')`;
      yield* sql`insert into history_usage(owner,session,start,model,input,cache_read,cache_write,output)
       select owner,session,at,'claude-opus-5-6',0,0,0,100000
       from history_sessions cross join unnest(array['2026-05-31T13:45Z','2026-05-31T14:00Z',
         '2026-06-30T13:45Z','2026-06-30T14:00Z']::timestamptz[]) as at`;

      const viewer = CurrentViewer.of({
        _tag: "SignedIn",
        userId: owner,
        role: "user",
        sessionHash: "test",
      });

      const activity = readRepositoryHistory({ owner, view: { _tag: "Activity" } });
      const read = Effect.provideService(CurrentViewer, viewer);
      assert.deepEqual((yield* activity.pipe(read)).cells, [
        {
          session: latest,
          machine,
          repository,
          title: "Latest",
          activeAt: "2026-06-05T00:00:00.000Z",
          tool: "codex",
        },
      ]);

      const usage = readRepositoryHistory({
        owner,
        view: {
          _tag: "Usage",
          from: "2026-06-01",
          to: "2026-06-30",
          timeZone: "Australia/Brisbane",
        },
      });

      assert.deepEqual((yield* usage.pipe(read)).cells, [
        { machine, repository, sessions: 2, cost: 8, unpriced: 0 },
      ]);
      assert.equal(
        (yield* activity.pipe(
          Effect.provideService(CurrentViewer, {
            _tag: "SignedIn",
            userId: other,
            role: "admin",
            sessionHash: "other",
          }),
          Effect.flip,
        ))._tag,
        "Denied",
      );
      assert.equal(
        (yield* usage.pipe(Effect.provideService(CurrentViewer, { _tag: "Anyone" }), Effect.flip))
          ._tag,
        "Denied",
      );
      yield* sql`update history_access set quarantined=true`;
      assert.equal((yield* activity.pipe(read, Effect.flip))._tag, "Denied");
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
