import { Array, DateTime, Option, String } from "effect";

import { markdownText } from "./markdownText.ts";

import type { Event } from "@fleetfrog/protocol/domain/history";

export interface SessionSummary {
  readonly startedAt: string | null;
  readonly activeAt: string | null;
  readonly prompts: number;
  readonly title: string | null;
  readonly reply: string | null;
}

export const excerptLength = 180;

const setupTags = [
  "environment_context",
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

const instructionFile = /^# AGENTS\.md instructions[^\n]*\s+<INSTRUCTIONS>/;

function setupEnd(text: string) {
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

function sample(body: string) {
  return body.slice(0, sampleLength).toWellFormed();
}

function excerpt(text: string) {
  const start = text.replace(/\s+/g, " ").trim();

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

export function promptExcerpt(body: string) {
  return excerpt(sample(withoutSetup(body)));
}

export function replyExcerpt(body: string) {
  return excerpt(markdownText(sample(body)));
}

const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export function readTime(at: string | null) {
  if (at === null || !isoTimestamp.test(at)) {
    return null;
  }

  return DateTime.make(at).pipe(
    Option.filter((time) => {
      const year = DateTime.getPartUtc(time, "year");

      return year >= 1 && year <= 9999;
    }),
    Option.map(DateTime.formatIso),
    Option.getOrNull,
  );
}

export function summarise(before: SessionSummary, events: readonly Event[]): SessionSummary {
  let { startedAt, activeAt, prompts, title } = before;

  for (const event of events) {
    const at = readTime(event.at);

    if (at !== null) {
      startedAt = startedAt === null || at < startedAt ? at : startedAt;
      activeAt = activeAt === null || at > activeAt ? at : activeAt;
    }

    const prompt = promptText(event);

    if (prompt !== "") {
      prompts++;
      title ??= excerpt(sample(prompt));
    }
  }

  const reply = Array.findLast(events, (event) =>
    event.kind === "assistant" ? Option.fromNullOr(replyExcerpt(event.body)) : Option.none(),
  );

  return {
    startedAt,
    activeAt,
    prompts,
    title,
    reply: Option.getOrElse(reply, () => before.reply),
  };
}
