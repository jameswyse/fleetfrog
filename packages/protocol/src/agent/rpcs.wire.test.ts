import { Array, Predicate, Schema, SchemaAST } from "effect";
import { Rpc } from "effect/rpc";
import { assert, test } from "ubqtest";

import { ActionUpdate } from "../domain/action.ts";
import { RunId } from "../domain/activity.ts";
import { PairingRpcs } from "../pairing/rpcs.ts";
import { HistoryBatch, HistoryKey, HistorySourceRequest } from "./history.ts";
import { AgentRpcs, HubCommand, ScanReport } from "./rpcs.ts";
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
  ["Report", Schema.Struct({ report: ScanReport })],
  ["ReportAction", Schema.Struct({ runId: RunId, update: ActionUpdate })],
  ["HistorySource", HistorySourceRequest],
  ["HistoryPosition", HistoryKey],
  ["HistoryBatch", HistoryBatch],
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
) {
  const root = SchemaAST.toType(schema.ast);

  function visit(field: string, ast: SchemaAST.AST, values: readonly unknown[]) {
    if (SchemaAST.isUnion(ast)) {
      const nullable = ast.types.length === 2 && ast.types.some(SchemaAST.isNull);

      for (const member of ast.types) {
        if (
          SchemaAST.isNever(member) ||
          (field.endsWith(".info.agentRuntime") &&
            SchemaAST.isLiteral(member) &&
            member.literal === "node")
        ) {
          continue;
        }

        const matching = values.filter(Schema.is(Schema.make(member)));
        const variant = field + " " + variantName(member);

        if (!nullable || ast === root || schema === HubCommand) {
          assert.greaterThan(matching.length, 0, "Missing " + variant);
        }

        visit(variant, member, matching);
      }
    } else if (SchemaAST.isObjects(ast)) {
      for (const { name, type } of ast.propertySignatures) {
        const fields = values.flatMap((value) =>
          Predicate.hasProperty(value, name) ? [value[name]] : [],
        );

        visit(field + "." + String(name), type, fields);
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

  visit(path, root, examples);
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
      checkMessages(
        `${tag} stream`,
        rpc.successSchema.success,
        examples.stream,
        tag === "Connect" ? HubCommand : rpc.successSchema.success,
      );
    } else {
      assert.equal(examples.stream, undefined);
    }
  });
}
