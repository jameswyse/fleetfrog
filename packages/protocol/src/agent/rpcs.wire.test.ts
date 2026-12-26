import { readFileSync } from "node:fs";

import { Array, Predicate, Schema, SchemaAST } from "effect";
import { Rpc } from "effect/rpc";
import { assert, test } from "ubqtest";

import recorded from "../domain/history.recorded.json" with { type: "json" };
import { Event } from "../domain/history.ts";
import activity from "../domain/sessionActivity.recorded.json" with { type: "json" };
import { SessionActivity } from "../domain/sessionActivity.ts";
import { PairingRpcs } from "../pairing/rpcs.ts";
import { HistoryActivity, HistoryBatch, HistoryKeys } from "./history.ts";
import { AgentRpcs, HubCommand } from "./rpcs.ts";
import { wireMessages } from "./testWireMessages.ts";

const Examples = Schema.Struct({
  payload: Schema.NonEmptyArray(Schema.Json),
  success: Schema.NonEmptyArray(Schema.Json),
  error: Schema.NonEmptyArray(Schema.Json),
  stream: Schema.optionalKey(Schema.NonEmptyArray(Schema.Json)),
});

const fixtures = Schema.decodeUnknownSync(Schema.Record(Schema.String, Examples), {
  onExcessProperty: "error",
})(wireMessages);

const rpcs = [...PairingRpcs.requests, ...AgentRpcs.requests];

const payloads = new Map<string, Schema.Codec<unknown, unknown>>([
  ["HistoryPositions", HistoryKeys],
  ["HistoryBatch", HistoryBatch],
  ["HistoryActivity", HistoryActivity],
]);

test("pairing and session RPCs all have golden messages", () => {
  assert.deepEqual(Object.keys(fixtures).toSorted(), rpcs.map(([tag]) => tag).toSorted());
});

function variantName(member: SchemaAST.AST) {
  if (SchemaAST.isLiteral(member)) {
    return String(member.literal);
  }

  if (SchemaAST.isObjects(member)) {
    for (const { type } of member.propertySignatures) {
      if (SchemaAST.isLiteral(type)) {
        return String(type.literal);
      }
    }
  }

  return member._tag;
}

function checkVariants(
  path: string,
  schema: Schema.Codec<unknown, unknown>,
  examples: readonly unknown[],
  excluded: readonly string[] = [],
) {
  const everyFieldHasExamples = schema !== Event;

  function visit(field: string, ast: SchemaAST.AST, values: readonly unknown[]) {
    if (SchemaAST.isUnion(ast)) {
      const nullable = ast.types.length === 2 && ast.types.some(SchemaAST.isNull);

      for (const member of ast.types) {
        const name = variantName(member);

        if (SchemaAST.isNever(member) || excluded.includes(name)) {
          continue;
        }

        const matching = values.filter(Schema.is(Schema.make(member)));
        const variant = field + " " + name;

        if (!nullable || everyFieldHasExamples) {
          assert.greaterThan(matching.length, 0, "Missing " + variant);
        }

        visit(variant, member, matching);
      }
    } else if (SchemaAST.isObjects(ast)) {
      for (const { name, type } of ast.propertySignatures) {
        const fields = values.flatMap((value) =>
          Predicate.hasProperty(value, name) ? [value[name]] : [],
        );

        const property = field + "." + String(name);

        if (everyFieldHasExamples && values.length > 0) {
          assert.greaterThan(fields.length, 0, "Missing " + property);
        }

        visit(property, type, fields);
      }
    } else if (SchemaAST.isArrays(ast)) {
      const arrays = values.filter((value) => Array.isArray(value));

      for (const [index, element] of ast.elements.entries()) {
        visit(
          field + "[" + String(index) + "]",
          element,
          arrays.map((array) => array[index]),
        );
      }

      for (const item of ast.rest) {
        visit(field + "[]", item, arrays.flat());
      }
    }
  }

  visit(path, SchemaAST.toType(schema.ast), examples);
}

function checkMessages(
  path: string,
  schema: Schema.Codec<unknown, unknown>,
  current: readonly Schema.Json[],
  known = schema,
) {
  const codec = Schema.toCodecJson(schema);
  const decode = Schema.decodeUnknownSync(codec);
  const encode = Schema.encodeSync(codec);

  const strict = Schema.decodeUnknownSync(Schema.toCodecJson(known), { onExcessProperty: "error" });

  const values = current.map((message) => {
    const value = strict(message);
    assert.deepEqual(encode(decode(message)), message, path);

    return value;
  });

  checkVariants(path, known, values);
}

for (const [tag, rpc] of rpcs) {
  test(`${tag} preserves its wire messages`, () => {
    const examples = fixtures[tag];
    assert(examples);
    const exit = Rpc.exitSchema(rpc);
    checkMessages(`${tag} payload`, rpc.payloadSchema, examples.payload, payloads.get(tag));
    checkMessages(`${tag} success`, exit.value, examples.success);
    checkMessages(`${tag} error`, exit.error, examples.error);

    if ("success" in rpc.successSchema) {
      assert(examples.stream);
      checkMessages(`${tag} stream`, rpc.successSchema.success, examples.stream);
    } else {
      assert.equal(examples.stream, undefined);
    }
  });
}

test("the hub reads every event the agent records", () => {
  checkMessages("session event", Event, Object.values(recorded).flat());
});

test("the hub reads every activity row the agent records", () => {
  checkMessages("session activity", SessionActivity, Object.values(activity).flat());
});

const AgentMessage = Schema.fromJsonString(
  Schema.Struct({ tag: Schema.String, payload: Schema.Json }),
);

const sentByAgents = Map.groupBy(
  readFileSync(new URL("agentMessages.sent.jsonl", import.meta.url), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => Schema.decodeSync(AgentMessage)(line)),
  ({ tag }) => tag,
);

test("the messages recorded from agents include every request", () => {
  assert.deepEqual([...sentByAgents.keys()].toSorted(), rpcs.map(([tag]) => tag).toSorted());
});

const notSentByAgents = [
  "AgentOutdated",
  "BranchExists",
  "CheckoutUnavailable",
  "DefaultBranch",
  "IgnoredFiles",
  "Interrupted",
  "MachineOffline",
  "RepositoriesOff",
  "StashesChanged",
  "UnreachableCommits",
];

for (const [tag, rpc] of rpcs) {
  test(`the hub reads ${tag} from agents already installed`, () => {
    const messages = sentByAgents.get(tag);
    assert(messages);
    const historyPayload = payloads.get(tag);
    const schema = historyPayload ?? rpc.payloadSchema;

    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(schema), {
      onExcessProperty: historyPayload ? "error" : "ignore",
    });

    checkVariants(
      tag,
      schema,
      messages.map(({ payload }) => decode(payload)),
      notSentByAgents,
    );
  });
}

test("the hub reads session events from agents already installed", () => {
  const batches = sentByAgents.get("HistoryBatch");
  assert(batches);
  const decodeBatch = Schema.decodeUnknownSync(HistoryBatch);

  const decodeEvent = Schema.decodeUnknownSync(Schema.fromJsonString(Event), {
    onExcessProperty: "error",
  });

  const events = batches
    .flatMap(({ payload }) => decodeBatch(payload).pieces)
    .join("")
    .trimEnd()
    .split("\n")
    .map((line) => decodeEvent(line));

  checkVariants("session event", Event, events);
});

test("agents already installed can read the version to update to", () => {
  const version = "1.2.3";
  const target = AgentRpcs.requests.get("TargetVersion");
  assert(target);

  assert.deepEqual(Schema.encodeSync(HubCommand)(HubCommand.cases.Update.make({ version })), {
    _tag: "Update",
    version,
  });

  assert.deepEqual(Schema.encodeUnknownSync(target.successSchema)({ version }), { version });
});

function requireFields(
  schema: Schema.Codec<unknown, unknown>,
  messages: readonly Schema.Json[],
  keys: readonly string[],
) {
  const decode = Schema.decodeUnknownSync(Schema.toCodecJson(schema));
  const checked = new Set<string>();

  for (const message of messages) {
    const copy = structuredClone(message);

    function visit(value: unknown) {
      if (Array.isArray(value)) {
        value.forEach(visit);
      } else if (Predicate.isObject(value)) {
        for (const [key, field] of Object.entries(value)) {
          if (keys.includes(key)) {
            Reflect.deleteProperty(value, key);
            assert.throws(() => decode(copy), Schema.SchemaError, key);
            value[key] = field;
            checked.add(key);
          }

          visit(field);
        }
      }
    }

    visit(copy);
  }

  assert.deepEqual([...checked].toSorted(), keys.toSorted());
}

test("commands require explicit targets and permissions", () => {
  const commands = fixtures.Connect?.stream;
  assert(commands);
  requireFields(HubCommand, commands, [
    "archiveFolder",
    "collectSessions",
    "worktree",
    "stashChanges",
    "discardChanges",
    "deleteBranch",
    "discardUniqueWork",
  ]);
});

test("the hub rejects incomplete machine, scan and action reports", () => {
  for (const [tag, keys] of [
    [
      "Connect",
      ["capabilities", "updatesItself", "agentRuntime", "system", "model", "kind", "hypervisor"],
    ],
    ["ReportInspection", ["sha"]],
    ["ReportLiveUsage", ["cpuUsedShare", "memoryUsedBytes"]],
    ["ReportUsage", ["cpuUsedShare", "holdsHome", "purgeableBytes", "memoryUsedBytes"]],
    [
      "Report",
      [
        "roots",
        "originUrl",
        "placement",
        "operation",
        "defaultBranch",
        "deletedBranches",
        "droppedStashes",
        "worktrees",
        "tip",
        "sha",
        "mergedPullRequests",
      ],
    ],
    [
      "ReportAction",
      [
        "stashedFiles",
        "discardedFiles",
        "savedCommits",
        "deletedIgnored",
        "branchDeleted",
        "skipped",
        "worktrees",
        "missing",
        "path",
        "branch",
      ],
    ],
  ] as const) {
    const rpc = AgentRpcs.requests.get(tag);
    const examples = fixtures[tag];
    assert(rpc && examples);
    requireFields(rpc.payloadSchema, examples.payload, keys);
  }
});
