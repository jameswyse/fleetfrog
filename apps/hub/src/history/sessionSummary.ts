import { Array, Option, String } from "effect";

import { personWords } from "@fleetfrog/protocol/transcript/personWords";

import {
  agentNotes,
  appNotes,
  isAgentMessage,
  readAppPrompt,
  readSender,
  wrapperClosings,
  wrapperOpenings,
} from "./apps/sessionApps.ts";
import { markdownText } from "./markdownText.ts";

import type { Event } from "@fleetfrog/protocol/domain/history";

interface SessionSummary {
  readonly startedAt: string | null;
  readonly activeAt: string | null;
  readonly prompts: number;
  readonly reply: string | null;
}

export const excerptLength = 180;

const setupTags = [
  "environment_context",
  "recommended_plugins",
  "fork-boilerplate",
  "user_instructions",
  "permissions instructions",
  "skills_instructions",
  "system-reminder",
  "task-notification",
  "subagent_notification",
  "turn_aborted",
  "command-name",
  "command-message",
  "command-args",
  "local-command-caveat",
  "local-command-stdout",
  "local-command-stderr",
  "bash-stdout",
  "bash-stderr",
];

const instructionFile = /^# AGENTS\.md instructions[^\n]*\n\s*<INSTRUCTIONS>/;

const upTo = (first: string, rest: string) => `(?:[^${first}]|${first}(?!${rest}))*${first}${rest}`;

const setupBlocks = [
  ...setupTags.map((name) => `<${name}>${upTo("<", `/${name}>`)}`),
  instructionFile.source.slice(1) + upTo("<", "/INSTRUCTIONS>"),
  `# Context from my IDE setup:${upTo("\\n", "## My request for Codex:")}`,
];

const commandOpening = "<command-message>[^<]*</command-message>\\s*<command-name>(?=/)";

const opening = (blocks: readonly string[]) =>
  `^(?:\\s*(?!${commandOpening})(?:${blocks.join("|")}))*\\s*`;

const anyOf = (patterns: readonly string[]) => `(?:${patterns.join("|")})`;

const setupBeforeWords = opening([...setupBlocks, ...wrapperOpenings, ...appNotes]);

export const beforeOwnWords = `${setupBeforeWords}(?:${commandOpening})?`;
export const openingCommand = setupBeforeWords + commandOpening;
export const tagsInCommand = ["</command-name>", "<command-args>", "</command-args>"];

export const openingWrapper = opening(setupBlocks) + anyOf(wrapperOpenings);
export const afterWrappedWords = `\\s*${anyOf(wrapperClosings)}`;
export const openingAgentNote = opening([...setupBlocks, ...wrapperOpenings]) + anyOf(agentNotes);

const typedCommand = new RegExp(
  `^${commandOpening}([^<]*)</command-name>\\s*(?:<command-args>([^]*?)(?:</command-args>|$))?`,
);

function setupEnd(text: string) {
  if (typedCommand.test(text)) {
    return undefined;
  }

  if (instructionFile.test(text)) {
    return "</INSTRUCTIONS>";
  }

  const tag = setupTags.find((name) => text.startsWith(`<${name}>`));

  return tag && `</${tag}>`;
}

const automaticMessage = /^(?:\[Request interrupted by user|Caveat: The messages below)/;

function withoutSetup(body: string) {
  let rest = body.trimStart();

  for (;;) {
    const closing = setupEnd(rest);

    if (closing === undefined) {
      return automaticMessage.test(rest) ? "" : rest.trimEnd();
    }

    const end = rest.indexOf(closing);

    if (end === -1) {
      return instructionFile.test(rest) ? "" : rest.trimEnd();
    }

    rest = rest.slice(end + closing.length).trimStart();
  }
}

export function promptText(event: Event) {
  return event.kind === "user" ? withoutSetup(event.body) : "";
}

const sampleLength = 16_384;

export function sample(body: string) {
  return body.slice(0, sampleLength).toWellFormed();
}

export function excerpt(text: string) {
  const start = text.replace(/[\s\p{Cc}]+/gu, " ").trim();

  if (String.isEmpty(start)) {
    return null;
  }

  const characters = Array.fromIterable(start);

  return characters.length <= excerptLength
    ? start
    : characters
        .slice(0, excerptLength)
        .join("")
        .replace(/ \S*$|.$/u, "…");
}

const mostRead = 131_072;
const reviewRequest = /^<user_action>[\s\S]*<action>review<\/action>/;
const editorContext = /^# Context from my IDE setup:[\s\S]*?\n## My request for Codex:\s*/;

const requestBody = (text: string) =>
  text.replace(editorContext, "").replace(typedCommand, "$1 $2");

export function openingMessage(body: string) {
  const { text } = readAppPrompt(withoutSetup(body));

  return typedCommand.exec(text)?.[2] ?? requestBody(text);
}

export function conversationPrompt(body: string) {
  return requestBody(readAppPrompt(withoutSetup(body)).text);
}

export function readRequest(body: string) {
  const { text, sender, message } = readAppPrompt(withoutSetup(body));

  if (reviewRequest.test(text)) {
    return { text: "Code review", sender, message };
  }

  const request = requestBody(text);
  const words = personWords(request.slice(0, mostRead), { cut: request.length > mostRead });

  return { text: sample(words), sender, message };
}

export function isFromAgent(body: string) {
  return isAgentMessage(withoutSetup(body));
}

export function promptSender(body: string) {
  return readSender(withoutSetup(body));
}

export function promptExcerpt(body: string) {
  return excerpt(readRequest(body).text);
}

export function replyExcerpt(body: string) {
  return excerpt(markdownText(sample(body)));
}

const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export function readTime(at: string | null) {
  if (at === null || !isoTimestamp.test(at)) {
    return null;
  }

  const time = new Date(at);
  const year = time.getUTCFullYear();

  return year >= 1 && year <= 9999 ? time.toISOString() : null;
}

export function summarise(before: SessionSummary, events: readonly Event[]): SessionSummary {
  let { startedAt, activeAt, prompts } = before;

  for (const event of events) {
    const at = readTime(event.at);

    if (at !== null) {
      startedAt = startedAt === null || at < startedAt ? at : startedAt;
      activeAt = activeAt === null || at > activeAt ? at : activeAt;
    }

    if (promptText(event) !== "") {
      prompts++;
    }
  }

  const reply = Array.findLast(events, (event) =>
    event.kind === "assistant" ? Option.fromNullOr(replyExcerpt(event.body)) : Option.none(),
  );

  return {
    startedAt,
    activeAt,
    prompts,
    reply: Option.getOrElse(reply, () => before.reply),
  };
}
