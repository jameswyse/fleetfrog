import { Predicate, Schema } from "effect";
import { McpSchema } from "effect/ai";

const decodeToolJson = Schema.decodeUnknownSync(McpSchema.ToolJson);

const rewrite = (
  schema: Schema.Top,
  change: (key: string, value: Schema.Json) => Schema.Json | undefined,
) => decodeToolJson(JSON.parse(JSON.stringify(Schema.toJsonSchemaDocument(schema).schema), change));

const largestInt32 = 2_147_483_647;

const saysLittle = (key: string, value: Schema.Json) =>
  key === "allOf" ||
  key === "prefixItems" ||
  (key === "additionalProperties" && value === true) ||
  (key === "maximum" && Number(value) >= largestInt32);

function shortenInput(key: string, value: Schema.Json) {
  if (saysLittle(key, value)) {
    return undefined;
  }

  return Predicate.hasProperty(value, "format") && value.format === "uuid"
    ? { type: "string", format: "uuid" }
    : value;
}

export const inputJsonSchema = (
  schema: Schema.Top & { readonly fields: Schema.Struct.Fields },
) => ({
  ...(Object.keys(schema.fields).length === 0
    ? { type: "object" as const, properties: {} }
    : rewrite(schema, shortenInput)),
  additionalProperties: false,
});

const limits = new Set([
  "additionalProperties",
  "allOf",
  "exclusiveMaximum",
  "exclusiveMinimum",
  "format",
  "maxLength",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "pattern",
  "prefixItems",
]);

const isPlainType = (value: Schema.Json): value is { readonly type: string } =>
  Predicate.hasProperty(value, "type") &&
  Predicate.isString(value.type) &&
  Object.keys(value).length === 1;

function simplify(key: string, value: Schema.Json) {
  if (limits.has(key) && !Predicate.isObject(value)) {
    return undefined;
  }

  return Predicate.hasProperty(value, "anyOf") &&
    Array.isArray(value.anyOf) &&
    value.anyOf.every(isPlainType)
    ? { type: [...new Set(value.anyOf.map(({ type }) => type))] }
    : value;
}

export const outputJsonSchema = (schema: Schema.Top) => rewrite(schema, simplify);
