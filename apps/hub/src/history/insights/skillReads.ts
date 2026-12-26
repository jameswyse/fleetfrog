import { Option, Schema } from "effect";

import { codexOutputHeader, codexScriptOpening } from "../activity/failureReason.ts";
import { literalShellRuns, shellTools } from "../activity/shellPrograms.ts";
import { scriptCandidates } from "./codexSkills.ts";
import { fileName, validSkill } from "./skillFiles.ts";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

export const skillTools = ["Skill", "skill", "Read", "read", "read_file", "view_file"];

const string = Schema.optionalKey(Schema.String);

const argumentsOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: string,
      workdir: string,
      id: string,
      skill: string,
      path: string,
      file_path: string,
      filePath: string,
      AbsolutePath: string,
      offset: Schema.optionalKey(Schema.Unknown),
      limit: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);

function read(skill: string | undefined, complete: boolean, measured = true) {
  return skill && validSkill.test(skill) ? [{ skill, complete, measured }] : [];
}

function shellReads(input: string) {
  const shell = literalShellRuns(input);

  if (!shell) {
    return [];
  }

  const reads = shell.runs.flatMap((run) => {
    if (run.kind !== "program") {
      return [];
    }

    const { program, args } = run;
    const [first, second] = args;

    const printed =
      program === "sed" && first === "-n" && /^\d+(?:,(?:\d+|\$))?p$/.test(second ?? "");

    if (!printed && !["cat", "head", "tail"].includes(program)) {
      return [];
    }

    const files = args.filter((arg) => !arg.startsWith("-") && !/^\d+$/.test(arg));
    const single = shell.single && (printed ? args.length === 3 : files.length === 1);

    const relative = args.at(-1);

    const parsed =
      single && (relative === "SKILL.md" || relative === "./SKILL.md")
        ? argumentsOf(input)
        : Option.none();

    const directory = Option.isSome(parsed)
      ? parsed.value.workdir?.split(/[/\\]/).findLast(Boolean)
      : undefined;

    return files.flatMap((path) =>
      read(fileName(path, directory), single && program === "cat" && args.length === 1, single),
    );
  });

  return [...new Map(reads.map((item) => [item.skill, item])).values()];
}

export function skillReads(agent: HistoryTool, tool: string, input: string) {
  if (shellTools.includes(tool)) {
    if (!input.includes("SKILL.md")) {
      return [];
    }

    return agent === "codex" && tool === "exec" ? scriptCandidates(input) : shellReads(input);
  }

  const parsed = argumentsOf(input);

  if (Option.isNone(parsed)) {
    return [];
  }

  const args = parsed.value;

  if (tool === "Skill" && (agent === "claude-code" || agent === "zcode")) {
    return read(args.skill, agent === "zcode", agent === "zcode");
  }

  if (tool === "skill" && (agent === "opencode" || agent === "deepseek")) {
    return read(args.name ?? args.id, true);
  }

  if (tool === "Read" || tool === "read" || tool === "view_file" || tool === "read_file") {
    const path = args.file_path ?? args.path ?? args.filePath ?? args.AbsolutePath;

    return read(
      fileName(path),
      agent === "pi" && args.offset === undefined && args.limit === undefined,
      agent !== "grok-build",
    );
  }

  return [];
}

const commandResult = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ output: Schema.String, exit_code: Schema.Int })),
);

export function returnedText(agent: HistoryTool, tool: string, body: string) {
  if (body === "[omitted]" || body.length === 0) {
    return null;
  }

  if (agent !== "codex" || !shellTools.includes(tool)) {
    return body;
  }

  const result = body.startsWith(codexScriptOpening) ? body.slice(codexScriptOpening.length) : body;
  const output = result.replace(codexOutputHeader, "");

  if (tool !== "exec" || !output.trimStart().startsWith("{")) {
    return output;
  }

  const parts = [];

  for (const line of output.trimStart().split(/\r?\n(?=\{)/)) {
    const parsed = commandResult(line);

    if (Option.isNone(parsed)) {
      return null;
    }

    if (parsed.value.exit_code === 0) {
      parts.push(parsed.value.output);
    }
  }

  return parts.length > 0 ? parts.join("\n") : null;
}

function setupRead(match: RegExpExecArray | null) {
  const [, skill, text] = match ?? [];

  return skill && validSkill.test(skill) && text ? [{ skill, text }] : [];
}

const kimiPrompt =
  /^User activated the skill "([^"]+)"\. Follow the loaded skill instructions\.\n\n([^]*)$/;

function kimiActivations(body: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;

  for (const { index, 0: tag } of body.matchAll(/^<skill-loaded [^>\n]+>$|^<\/skill-loaded>$/gm)) {
    depth += tag === "</skill-loaded>" ? -1 : 1;

    if (depth === 0) {
      const end = index + tag.length;
      parts.push(body.slice(start, end));
      start = end + 1;
    }
  }

  return start === body.length + 1 ? parts : [body];
}

export function setupSkills(agent: HistoryTool, body: string) {
  if (agent === "kimi-code") {
    const prompt = kimiPrompt.exec(body);

    if (prompt && !prompt[2]?.startsWith(`<skill-loaded name="${prompt[1]}"`)) {
      return setupRead(prompt);
    }

    const skills = kimiActivations(body).flatMap((part) => {
      const text =
        kimiPrompt.exec(part)?.[2] ??
        part.replace(/^Skill tool loaded instructions for this request\. Follow them\.\n\n/, "");

      return setupRead(/^<skill-loaded name="([^"]+)"[^>]*>\n([^]*)\n<\/skill-loaded>$/.exec(text));
    });

    return [...new Map(skills.map((item) => [item.skill, item])).values()];
  }

  if (agent === "pi") {
    return setupRead(
      /^<skill name="([^"]+)" location="[^"]+">\n([^]*?)\n<\/skill>(?:\n\n[^]*)?$/.exec(body),
    );
  }

  if (agent === "opencode" || agent === "deepseek") {
    return setupRead(/^<skill_content name="([^"]+)">([^]*)<\/skill_content>$/.exec(body));
  }

  return [];
}
