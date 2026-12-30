import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { RequestedSetting } from "@fleetfrog/protocol/dashboard/settingApproval";

import { reviewSettings } from "../approvals/reviewSettings.ts";
import { demoClientId } from "./demoClient.ts";
import { outdatedAddressId } from "./demoProblems.ts";
import { DemoVisitor } from "./demoVisitor.ts";
import { uuidFrom } from "./demoWorld.ts";

export const seedApproval = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { userId: owner } = yield* DemoVisitor;

  const change = RequestedSetting.cases.DismissProblem.make({
    input: { problem: outdatedAddressId, dismiss: true },
  });

  const { inspect } = yield* reviewSettings;
  const { name, target, facts } = yield* inspect(owner, demoClientId, change);
  yield* sql`insert into approval_requests
    (id,owner,client,action,target,name,input_json,seen_json,asked_revision,expires_at)
    values (${uuidFrom("demo approval")},${owner},${demoClientId},'ChangeSettings',${change._tag + "/" + target},${name},
    ${JSON.stringify({ change })},${JSON.stringify([facts])},${facts},now()+interval '24 hours')`;
});
