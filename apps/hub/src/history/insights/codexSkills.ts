import { commandsIn, programName } from "../activity/shellPrograms.ts";
import { stringOrComment } from "../apps/sessionApps.ts";
import { fileName, validSkill } from "./skillFiles.ts";

const braceList =
  /(?:^|\/)([\p{L}\p{N}_.:-]{0,127})\{([\p{L}\p{N}_.:-]+(?:,[\p{L}\p{N}_.:-]+)+)\}([\p{L}\p{N}_.:-]{0,127})\/SKILL\.md$/u;

function expandOperand(word: string) {
  const [, prefix = "", list, suffix = ""] = braceList.exec(word) ?? [];

  if (list) {
    return list.split(",").map((name) => prefix + name + suffix + "/SKILL.md");
  }

  return [word.replace(/^(["'])([^]*)\1$/, "$2")];
}

function readOperands([program = "", ...words]: readonly string[]) {
  switch (programName(program)) {
    case "cat":
      return { complete: true, args: words.flatMap(expandOperand) };
    case "head":
    case "tail":
      return {
        complete: false,
        args: words.flatMap(expandOperand).filter((word) => word !== "-n" && !/^-?\d+$/.test(word)),
      };

    case "sed": {
      const args = words.flatMap(expandOperand);

      if (args[0] === "-n" && /^\d+(?:,(?:\d+|\$))?p$/.test(args[1] ?? "")) {
        return { complete: false, args: args.slice(2) };
      }
    }
  }

  return null;
}

function mapsLiteralFiles(code: string) {
  const list = /(?:\b(\w+)\s*=\s*)?\[\s*@(?:\s*,\s*@)*(?:\s*,)?\s*\]\s*(\.map\s*\()?/.exec(code);

  return (
    Boolean(list?.[2]) ||
    (list?.[1] !== undefined && /\b(\w+)\.map\s*\(/.exec(code)?.[1] === list[1])
  );
}

const skillPath = /(?:^|[\\/\s"'])([^\\/\s"']+)[\\/]SKILL\.md(?![\w.-])/gu;

function mentionedSkills(command: readonly string[]) {
  const program = programName(command[0]);

  if (
    ["grep", "rg", "wc", "echo", "git", "tee"].includes(program) ||
    (program === "sed" && command[1] !== "-n")
  ) {
    return [];
  }

  return [...command.join(" ").matchAll(skillPath)].flatMap(([, folder]) =>
    folder && validSkill.test(folder) ? [folder] : [],
  );
}

export function scriptCandidates(input: string) {
  const names = new Set<string>();
  const reads = [];
  const paths: string[] = [];
  const directories = new Set<string>();
  let arrays = 0;
  let results = 0;
  let mixed = /\.(?:slice|substr|substring|split)\s*\(/.test(input);

  for (const { index, 0: literal } of input.matchAll(stringOrComment)) {
    if (literal.startsWith("/") || literal === input) {
      continue;
    }

    const value = literal.slice(1, -1).replace(/\\(["'])/g, "$1");
    const before = input.slice(Math.max(0, index - 40), index).trimEnd();
    const item = before.endsWith("[") || (arrays > 0 && before.endsWith(","));

    if (before.endsWith("[")) {
      arrays++;
    }

    if (/\bworkdir["']?\s*:$/.test(before)) {
      directories.add(value.split(/[/\\]/).findLast(Boolean) ?? "");
      continue;
    }

    if (/\bjustification["']?\s*:$/.test(before)) {
      continue;
    }

    const clauses = commandsIn(value.replace(/(?<!<)<(?![<>&])/g, " "));
    const commands = clauses.map(readOperands);
    const hasRead = commands.some(Boolean);

    if (!item || hasRead) {
      for (const skill of clauses.flatMap(mentionedSkills)) {
        names.add(skill);
      }
    }

    if (hasRead) {
      mixed ||= /[|<>]/.test(value);
      reads.push(...commands);
      results++;
    } else if (item) {
      paths.push(value);
    } else if (
      before.endsWith("=") ||
      /\b(?:command|cmd)["']?\s*:$/.test(before) ||
      (before.endsWith("(") && !/\b(?:load|store)\($/.test(before))
    ) {
      mixed = true;
    }
  }

  const directory =
    !mixed && results === 1 && directories.size === 1
      ? directories.values().next().value
      : undefined;

  const code = input.replace(stringOrComment, "@");
  const literalList = arrays === 1 && mapsLiteralFiles(code);
  const files = new Map<string, boolean>();

  for (const read of reads) {
    if (!read) {
      mixed = true;
      continue;
    }

    const mapped = read.args.length === 1 && /^\$\{\w+\}$/.test(read.args[0] ?? "");
    const operands = mapped ? (literalList ? paths.splice(0) : []) : read.args;

    if (mapped) {
      results += operands.length - 1;
    }

    if (!operands.length || (!read.complete && read.args.length > 1)) {
      mixed = true;
    }

    for (const path of operands) {
      const skill = fileName(path, directory);

      if (!skill || files.has(skill)) {
        mixed = true;
      } else {
        names.add(skill);
        files.set(skill, read.complete);
      }
    }
  }

  if (arrays === 1 && !/\.filter\s*\(/.test(input)) {
    for (const path of paths) {
      const skill = fileName(path);

      if (skill) {
        names.add(skill);
      }
    }
  }

  const separate = results === files.size && !/\+|\.join\s*\(/.test(input);
  const prints = code.match(/\btext\s*\(/g)?.length ?? 0;
  const commands = code.match(/\b(?:exec_command|shell_command|shell|eval)\s*\(/g)?.length ?? 0;

  const measured =
    !mixed &&
    prints <= results &&
    commands <= results &&
    paths.length === 0 &&
    names.size === files.size &&
    (results === 1 || separate);

  return [...names].map((skill) => {
    const file = { skill, complete: measured && files.get(skill) === true, measured };

    return results > 1 ? { ...file, separate: true } : file;
  });
}

const nameLine =
  /^(?:name|"name"|'name'):[ \t]*(?:[>|][+-]?[ \t]*\r?\n[ \t]+)?(["']?)([^\s"']+)\1[ \t]*(?:#.*)?$/m;

function headersOf(text: string) {
  const headers = [];
  let opening: { start: number; notice: number } | undefined;
  let fence: string | undefined;

  for (const { index, 0: line, 1: warning } of text.matchAll(
    /^(?:(Warning: truncated output[^\n]*(?:\nTotal output lines: \d+)?\n+)?---[ \t]*| {0,3}(?:\x60{3}|~{3})[^\n]*)\r?$/gm,
  )) {
    if (!warning && line[0] !== "-") {
      const marker = line.trim();

      if (!fence) {
        fence = /^(\x60+|~+)/.exec(marker)?.[1];
      } else if (marker.startsWith(fence) && /^(?:\x60+|~+)$/.test(marker)) {
        fence = undefined;
      }
    } else if (!fence) {
      const name = opening && nameLine.exec(text.slice(opening.start, index))?.[2];

      if (opening && name) {
        headers.push({ name, ...opening });
        opening = undefined;
      } else {
        opening = { start: index + (warning?.length ?? 0), notice: index };
      }
    }
  }

  return headers;
}

export function confirmedScriptReads(
  candidates: readonly {
    skill: string;
    measured: boolean;
    complete: boolean;
    separate?: boolean;
  }[],
  output: string,
): { skill: string; complete: boolean; text: string | null; shortened?: boolean }[] {
  const text = output.replace(/^\s*\n/, "");
  const headers = headersOf(text);
  const files = new Map(candidates.map((candidate) => [candidate.skill, candidate]));

  const all =
    headers.length === files.size &&
    new Set(headers.map(({ name }) => name)).size === files.size &&
    headers.every(({ name }) => files.has(name));

  const first = headers[0];

  if (first?.notice === 0 && !files.has(first.name)) {
    return [];
  }

  const measured = all && first?.notice === 0;
  const confirmed = headers.length > files.size ? headers.slice(0, 1) : headers;

  return confirmed.flatMap(({ name, start, notice }, index) => {
    const file = files.get(name);

    if (!file) {
      return [];
    }

    files.delete(name);
    const next = headers[index + 1];
    const end = next ? next.notice - (file.separate ? 1 : 0) : text.length;

    const read = {
      skill: name,
      complete: measured && start === notice && file.complete,
      text: measured && file.measured ? text.slice(start, end) : null,
    };

    return [start === notice ? read : { ...read, shortened: true }];
  });
}
