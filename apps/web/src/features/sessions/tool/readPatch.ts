import { Option, Schema } from "effect";

export type FileAction = "changed" | "created" | "deleted";

export interface PatchLine {
  readonly kind: "same" | "removed" | "added" | "skipped";
  readonly text: string;
}

export interface PatchedFile {
  readonly action: FileAction;
  readonly path: string;
  readonly movedTo: string | null;
  readonly lines: ReadonlyArray<PatchLine>;
}

export type PatchedText =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "files"; readonly files: ReadonlyArray<PatchedFile> };

const opening = /\*\*\* Begin Patch(\r?\n|\\n)/g;
const closing = /\r?\n\*\*\* End Patch/;
const quotedClosing = /[^\\](?:\\\\)*\\n\*\*\* End Patch/;
const fileHeading = /^\*\*\* (Add|Delete|Update) File: (.+)$/;
const moveHeading = /^\*\*\* Move to: (.+)$/;
const placeHeading = /^@@ ?(.*)$/;
const endOfFile = "*** End of File";

const actions = new Map<string, FileAction>([
  ["Add", "created"],
  ["Delete", "deleted"],
  ["Update", "changed"],
]);

const lineKinds = new Map<string, PatchLine["kind"]>([
  ["", "same"],
  [" ", "same"],
  ["-", "removed"],
  ["+", "added"],
]);

const applies = /apply_?patch/i;
const onlyQuote = /^\s*"?$/;
const inTemplate = /(?<!\braw)`\s*$/;

const templateEscapes = new Map([
  ..."`$\\{}\"'".split("").map((character) => [character, character] as const),
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["\n", ""],
]);

const decodeQuoted = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

function decodeTemplate(recorded: string) {
  const isKnown = Array.from(recorded.matchAll(/\\([^])/g)).every(([, character = ""]) =>
    templateEscapes.has(character),
  );

  return isKnown
    ? recorded.replace(/\\([^])/g, (_, character: string) => templateEscapes.get(character) ?? "")
    : null;
}

function decodePatch(recorded: string, before: string, isQuoted: boolean) {
  if (isQuoted) {
    return Option.getOrNull(decodeQuoted(`"${recorded}"`));
  }

  return inTemplate.test(before) ? decodeTemplate(recorded) : recorded;
}

function readFiles(patch: string) {
  const files: Array<{
    action: FileAction;
    path: string;
    movedTo: string | null;
    lines: PatchLine[];
  }> = [];

  for (const line of patch.split(/\r?\n/).slice(1, -1)) {
    const [, verb = "", path = ""] = fileHeading.exec(line) ?? [];
    const action = actions.get(verb);

    if (action !== undefined) {
      files.push({ action, path, movedTo: null, lines: [] });
      continue;
    }

    const file = files.at(-1);

    if (file === undefined) {
      return null;
    }

    const place = placeHeading.exec(line)?.[1];
    const movedTo = moveHeading.exec(line)?.[1];
    const kind = lineKinds.get(line.slice(0, 1));

    if (place !== undefined) {
      if (place !== "" || file.lines.length > 0) {
        file.lines.push({ kind: "skipped", text: place });
      }
    } else if (movedTo !== undefined) {
      file.movedTo = movedTo;
    } else if (kind !== undefined) {
      file.lines.push({ kind, text: line.slice(1) });
    } else if (line !== endOfFile) {
      return null;
    }
  }

  return files.length === 0 ? null : files;
}

export function readPatches(text: string): ReadonlyArray<PatchedText> {
  const found: PatchedText[] = [];
  let from = 0;

  for (const { index, 1: newline = "" } of text.matchAll(opening)) {
    const isApplied = applies.test(text) || onlyQuote.test(text.slice(0, index));

    if (index < from || !isApplied) {
      continue;
    }

    const isQuoted = newline.startsWith("\\");
    const closed = (isQuoted ? quotedClosing : closing).exec(text.slice(index));

    if (closed === null) {
      continue;
    }

    const end = index + closed.index + closed[0].length;
    const recorded = text.slice(index, end);

    const patch = decodePatch(recorded, text.slice(from, index), isQuoted);
    const files = patch === null ? null : readFiles(patch);

    if (files !== null) {
      found.push({ kind: "text", text: text.slice(from, index) }, { kind: "files", files });
      from = end;
    }
  }

  if (found.length === 0) {
    return [{ kind: "text", text }];
  }

  return [...found, { kind: "text" as const, text: text.slice(from) }].flatMap(
    (part): ReadonlyArray<PatchedText> => {
      if (part.kind === "files") {
        return [part];
      }

      const around = part.text.replace(/^\s*\n/, "").trimEnd();

      return around === "" ? [] : [{ kind: "text", text: around }];
    },
  );
}
