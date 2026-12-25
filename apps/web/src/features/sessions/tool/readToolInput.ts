import { Option, Predicate, Schema } from "effect";

import { diffLines } from "../../diff/diffLines.ts";
import { type FileAction, type PatchedFile, type PatchedText, readPatches } from "./readPatch.ts";

import type { EditedLine } from "../../diff/editedLines.ts";

export interface EditLine {
  readonly kind: EditedLine["kind"];
  readonly texts: readonly [number, ...number[]];
  readonly number: number | null;
}

export interface FileEdit {
  readonly kind: "edit";
  readonly action: FileAction;
  readonly path: number | null;
  readonly movedTo: number | null;
  readonly lines: ReadonlyArray<EditLine>;
}

export interface RecordedText {
  readonly kind: "text";
  readonly text: number;
}

type InputPart = FileEdit | RecordedText;

export interface InputField {
  readonly name: number;
  readonly value: ReadonlyArray<InputPart>;
}

export interface ReadInput {
  readonly texts: ReadonlyArray<string>;
  readonly parts: ReadonlyArray<InputPart>;
  readonly fields: ReadonlyArray<InputField>;
}

type Entry = readonly [name: string, value: unknown];
type TextEntry = readonly [name: string, value: string];

const decodeFields = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

const canonical = (json: string) =>
  json.replace(/("(?:[^"\\]|\\.)*")|\s+/g, (_, text?: string) =>
    text === undefined ? "" : JSON.stringify(JSON.parse(text)),
  );

const pathNames = ["file_path", "filePath", "path"];
const beforeNames = ["old_string", "oldString", "old_str", "oldText"];
const afterNames = ["new_string", "newString", "new_str", "newText"];

const isNamed = (entry: Entry, names: readonly string[]): entry is TextEntry =>
  names.includes(entry[0]) && Predicate.isString(entry[1]);

function findSides(entries: ReadonlyArray<Entry>) {
  const sides = entries.filter((entry) => isNamed(entry, [...beforeNames, ...afterNames]));
  const [first, second] = sides;

  return sides.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    isNamed(first, beforeNames) !== isNamed(second, beforeNames)
    ? sides
    : null;
}

const isOff = ([, value]: Entry) => value === false;

function findReplacements(entries: ReadonlyArray<Entry>) {
  const sides = findSides(entries);

  if (sides !== null) {
    return [sides];
  }

  const edits = entries.find(([name]) => name === "edits")?.[1];

  const each = Array.isArray(edits)
    ? edits.map((edit) => {
        const recorded = Object.entries(Predicate.isObject(edit) ? edit : {});

        return recorded.filter((entry) => !isOff(entry)).length === 2 ? findSides(recorded) : null;
      })
    : [];

  return each.every(Predicate.isNotNull) ? each : [];
}

function readFields(body: string) {
  const fields = Option.getOrNull(decodeFields(body));
  const entries = Object.entries(fields ?? {});

  return entries.length === 0 || JSON.stringify(fields) !== canonical(body) ? null : entries;
}

export function readToolInput(body: string, editedLine: number | null): ReadInput {
  const texts: string[] = [];
  const add = (text: string) => texts.push(text) - 1;

  const addLines = (text: string) => {
    const lines = text === "" ? [] : text.split("\n");
    const from = texts.length;

    for (const line of lines) {
      add(line);
    }

    return { lines, from };
  };

  type AddedLines = ReturnType<typeof addLines>;

  const compare = (
    before: AddedLines,
    after: AddedLines,
    firstLine: number | null,
  ): ReadonlyArray<EditLine> => {
    const numberOf = (place: number) => (firstLine === null ? null : firstLine + place);

    const wholeLines = [before, after].every(
      ({ lines }) => lines.length === 0 || lines.at(-1) === "",
    );

    const compared = ({ lines }: AddedLines) => (wholeLines ? lines.slice(0, -1) : lines);

    return diffLines(compared(before), compared(after)).map((change) => {
      switch (change.kind) {
        case "same":
          return {
            kind: change.kind,
            texts: [before.from + change.before, after.from + change.after],
            number: numberOf(change.after),
          };
        case "removed":
          return {
            kind: change.kind,
            texts: [before.from + change.before],
            number: numberOf(change.before),
          };
        case "added":
          return {
            kind: change.kind,
            texts: [after.from + change.after],
            number: numberOf(change.after),
          };

        default: {
          const _exhaustive: never = change;

          return _exhaustive;
        }
      }
    });
  };

  const addFile = ({ action, path, movedTo, lines }: PatchedFile): FileEdit => {
    const shortened = lines.findIndex(({ text }) => text.includes("[redacted]"));
    const whole = shortened === -1 ? lines.length : shortened + 1;

    return {
      kind: "edit",
      action,
      path: add(path),
      movedTo: movedTo === null ? null : add(movedTo),
      lines: lines.map(({ kind, text }, index) => ({
        kind,
        texts: [add(text)],
        number: action === "created" && index < whole ? index + 1 : null,
      })),
    };
  };

  const addPart = (part: PatchedText): ReadonlyArray<InputPart> =>
    part.kind === "text" ? [{ kind: part.kind, text: add(part.text) }] : part.files.map(addFile);

  const entries = readFields(body);

  if (entries === null) {
    return { texts, parts: readPatches(body).flatMap(addPart), fields: [] };
  }

  const replacements = findReplacements(entries);
  const sides = replacements.flat();
  const added = new Map<TextEntry, AddedLines>();
  const namesFile = entries.some((entry) => isNamed(entry, pathNames));
  const parts: InputPart[] = [];
  const fields: InputField[] = [];
  let path: number | null = null;

  for (const entry of entries) {
    const [name, value] = entry;
    const own = name === "edits" ? sides : sides.filter((side) => side === entry);

    if (own.length > 0) {
      for (const side of own) {
        added.set(side, addLines(side[1]));
      }
    } else if (sides.length > 0 && isNamed(entry, pathNames)) {
      path = add(entry[1]);
    } else if (sides.length === 0 || !isOff(entry)) {
      const text = Predicate.isString(value) ? value : JSON.stringify(value, null, 2);

      const read: ReadonlyArray<PatchedText> = namesFile
        ? [{ kind: "text", text }]
        : readPatches(text);

      if (read.every(({ kind }) => kind === "files")) {
        parts.push(...read.flatMap(addPart));
      } else {
        fields.push({ name: add(name), value: read.flatMap(addPart) });
      }
    }
  }

  if (sides.length === 0) {
    return { texts, parts, fields };
  }

  const linesOf = (replacement: ReadonlyArray<TextEntry>, names: readonly string[]) => {
    const side = replacement.find((entry) => isNamed(entry, names));

    return (side && added.get(side)) ?? { lines: [], from: 0 };
  };

  const lines = replacements.flatMap((replacement, index): ReadonlyArray<EditLine> => [
    ...(index === 0 ? [] : [{ kind: "skipped" as const, texts: [add("")] as const, number: null }]),
    ...compare(
      linesOf(replacement, beforeNames),
      linesOf(replacement, afterNames),
      replacements.length === 1 ? editedLine : null,
    ),
  ]);

  return {
    texts,
    parts: [{ kind: "edit", action: "changed", path, movedTo: null, lines }, ...parts],
    fields,
  };
}
