import { Option, Predicate, Schema } from "effect";

export interface InputField {
  readonly name: string;
  readonly value: string;
  readonly short: boolean;
}

const decodeFields = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

const longestShort = 160;

const withoutSpacing = (json: string) => json.replace(/("(?:[^"\\]|\\.)*")|\s+/g, "$1");

export function inputFields(body: string): ReadonlyArray<InputField> | null {
  const fields = Option.getOrNull(decodeFields(body));
  const entries = Object.entries(fields ?? {});

  return entries.length === 0 || JSON.stringify(fields) !== withoutSpacing(body)
    ? null
    : entries.map(([name, written]) => {
        const value = Predicate.isString(written) ? written : JSON.stringify(written, null, 2);

        return { name, value, short: value.length <= longestShort && !value.includes("\n") };
      });
}
