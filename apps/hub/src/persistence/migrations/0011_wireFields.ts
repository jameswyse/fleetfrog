import { Effect, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";

const empty = { items: [], total: 0 };
const changes = { stashedFiles: 0, savedCommits: 0, discardedFiles: 0 };

function actionFields(tag: unknown): Schema.JsonObject {
  switch (tag) {
    case "Switch":
      return { stashChanges: false, discardChanges: false };
    case "RemoveWorktree":
      return { discardChanges: false };
    case "Delete":
      return { discardUniqueWork: false };
    case "Switched":
      return changes;
    case "WorktreeRemoved":
      return { ...changes, deletedIgnored: 0 };
    case "BranchesDeleted":
      return { skipped: [] };
    case "Archived":
    case "Unarchived":
      return { worktrees: [] };
    case "StashesDropped":
      return { missing: 0 };
    case "Restored":
      return { path: null, branch: null };
    default:
      return {};
  }
}

function fill(target: unknown, missing: Schema.JsonObject) {
  if (Predicate.isObject(target)) {
    for (const [key, value] of Object.entries(missing)) {
      if (!Object.hasOwn(target, key)) {
        target[key] = value;
      }
    }
  }
}

function fillItems(list: unknown, missing: Schema.JsonObject) {
  if (Predicate.isObject(list) && Array.isArray(list.items)) {
    for (const item of list.items) {
      fill(item, missing);
    }
  }
}

const record = Schema.Record(Schema.String, Schema.Unknown);
const json = Schema.fromJsonString(record);

const readings = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      info_json: json,
      usage_json: Schema.NullOr(json),
      trash_json: Schema.fromJsonString(Schema.Array(record)),
    }),
  ),
);

const checkouts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      machine_id: Schema.String,
      path: Schema.String,
      checkout_json: json,
    }),
  ),
);

const runs = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      request_json: json,
      outcome_json: Schema.NullOr(json),
    }),
  ),
);

export const wireFields = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  for (const row of yield* sql`select id,info_json,usage_json,trash_json from machines`.pipe(
    Effect.flatMap(readings),
  )) {
    const before = JSON.stringify(row);
    fill(row.info_json, { agentRuntime: "node", system: null });
    fill(row.info_json.system, { model: null, kind: null, hypervisor: null });
    fill(row.usage_json, { memoryUsedBytes: null });
    fill(row.usage_json?.disk, { purgeableBytes: 0 });

    for (const item of row.trash_json) {
      fill(item, { worktrees: [] });
    }

    if (JSON.stringify(row) === before) {
      continue;
    }

    yield* sql`update machines set info_json=${JSON.stringify(row.info_json)},
      usage_json=${row.usage_json === null ? null : JSON.stringify(row.usage_json)},
      trash_json=${JSON.stringify(row.trash_json)} where id=${row.id}`;
  }

  for (const row of yield* sql`select machine_id,path,checkout_json from checkouts`.pipe(
    Effect.flatMap(checkouts),
  )) {
    const checkout = row.checkout_json;
    const before = JSON.stringify(checkout);
    fill(checkout, { originUrl: null, placement: { _tag: "Repositories" } });

    if (Predicate.isObject(checkout.placement) && checkout.placement._tag === "Projects") {
      checkout.placement._tag = "Repositories";
    }

    fill(checkout.github, { mergedPullRequests: [] });

    if (Predicate.isObject(checkout.status) && Predicate.isObject(checkout.status.git)) {
      const git = checkout.status.git;
      fill(git, {
        operation: null,
        defaultBranch: null,
        deletedBranches: empty,
        droppedStashes: empty,
        worktrees: [],
      });
      fillItems(git.branches, { tip: null });
      fillItems(git.stashes, { sha: null });
    }

    const after = JSON.stringify(checkout);

    if (after === before) {
      continue;
    }

    yield* sql`update checkouts set checkout_json=${after}
      where machine_id=${row.machine_id} and path=${row.path}`;
  }

  for (const row of yield* sql`select id,request_json,outcome_json from action_runs`.pipe(
    Effect.flatMap(runs),
  )) {
    const before = JSON.stringify(row);
    fill(row.request_json, actionFields(row.request_json._tag));
    const result = row.outcome_json?.result;

    if (Predicate.isObject(result)) {
      fill(result, actionFields(result._tag));
    }

    if (JSON.stringify(row) === before) {
      continue;
    }

    yield* sql`update action_runs set request_json=${JSON.stringify(row.request_json)},
      outcome_json=${row.outcome_json === null ? null : JSON.stringify(row.outcome_json)} where id=${row.id}`;
  }
});
