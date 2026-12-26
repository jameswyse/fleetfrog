import { Option, Schema } from "effect";

import type { SessionApp } from "./sessionApp.ts";

const wrapper = {
  before:
    /^(?:<timestamp>[^<]*<\/timestamp>\s*)?(?:<user_query>\s*)?<t3_code_(?:orchestration_)?instructions>(?:[^<]|<(?!\/t3_code_))*<\/t3_code_(?:orchestration_)?instructions>\s*<user_request>\s*/,
  after: /<\/user_request>(?:[^<]|<(?!\/user_request>))*$/,
};

const placeholderTitle = /^T3 Code (?=\S*$)\S*?[0-9a-f]{8}/;

const agentNote =
  /^\[T3 Code: (?:the agent in T3 thread "([^"\s]{1,200})"(?: on linked environment "[^"\n]*")? sent this message, not the user\.|this message came through T3 Code's tools, not from the user typing in this chat\.)\]\s*/;

const ownNotice =
  /^(?:Delegated task "[^\n]*" \[\w+\] in child thread |Update on pull request #\d+ \([^\s)]+\), which T3 Code is watching for you:|Pull request #\d+ \([^\s)]+\) was merged into |The thread you launched, \[[^\n]*\]\(t3-thread:\/\/[^\s)]+\), ended: )/;

const scheduleNote =
  /^\[T3 Code: scheduled task "[^"\n]*" sent this prompt, not the user typing in this chat\.\]\s*/;

const delegatedRole = /^Act as the [a-z_-]{1,40} sub-agent for this task\.\n\n\s*/;

const handoffOpening = "Provider context handoff. Thread: ";

const handoffWithinThread = new RegExp(
  `^Context handoff \\((?:full_thread_summary|delta_since_target_last_seen)\\):\\n${RegExp.escape(handoffOpening)}(\\S{1,200}?)\\. Covered app runs: (\\d+-\\d+)\\.`,
);

const currentThread = /"currentThreadId":\s*"([^"\\]{1,200})"/g;

const threadIn = new Map([
  [
    "orchestrator_capabilities",
    /"parentThreadId":\s*"([^"\\]{1,200})",\s*"inheritedProviderInstanceId"/g,
  ],
  ["t3_thread_list", currentThread],
  ["t3_thread_search", currentThread],
  ["t3_thread_update", /"threadId":\s*"([^"\\]{1,200})",\s*"action"/g],
  ["t3_thread_configure", /"threadId":\s*"([^"\\]{1,200})",\s*"modelSelection"/g],
]);

const takesThread = new Set(["t3_thread_update", "t3_thread_configure"]);

const ownThreadArguments =
  /^\s*\{\s*(?:(["']?)(?!threadId\b)\w+\1\s*:\s*(?:"(?:[^"\\\n]|\\.)*"|'[^'\\\n]*'|`[^`\\$]*`|[\w.]+)\s*(?:,\s*|(?=\})))*\}\s*$/;

const givenTitle = /\btitle["']?\s*:\s*(?:"((?:[^"\\\n]|\\.)*)"|'([^'\\\n]*)'|`([^`\\$]*)`)/;

const decodeQuoted = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

function readTitle(input: string) {
  const found = givenTitle.exec(input);
  const quoted = found?.[1];

  return quoted === undefined
    ? (found?.[2] ?? found?.[3] ?? null)
    : Option.getOrNull(decodeQuoted(`"${quoted}"`));
}

function withoutWrapper(prompt: string) {
  const request = prompt.replace(wrapper.before, "");

  return request === prompt ? prompt : request.replace(wrapper.after, "").trimEnd();
}

function onlyThread(tool: string, result: string) {
  const naming = threadIn.get(tool);

  const [thread = null, ...others] = new Set(
    naming && Array.from(result.matchAll(naming), ([, named]) => named),
  );

  return others.length === 0 ? thread : null;
}

export const t3Code: SessionApp = {
  name: "T3 Code",
  server: "t3-code",
  tools: [...threadIn.keys()],
  wrapper,
  placeholderTitle,
  notes: [agentNote, delegatedRole, scheduleNote],
  sentByAgent: [agentNote, delegatedRole, ownNotice],
  sentByApp: [ownNotice, scheduleNote],
  unwrap: (prompt) => {
    const request = withoutWrapper(prompt);
    const [note = "", thread = null] = agentNote.exec(request) ?? [];
    const message = request.slice(note.length);
    const text = message.replace(delegatedRole, "");

    if (text !== request) {
      return { text, sentBy: "agent", thread };
    }

    const typed = request.replace(scheduleNote, "");

    return typed === prompt ? null : { text: typed, sentBy: "person", thread: null };
  },
  readCall: ({ tool, input, result }) => {
    if (!takesThread.has(tool)) {
      return { thread: onlyThread(tool, result), title: null };
    }

    return ownThreadArguments.test(input)
      ? { thread: onlyThread(tool, result), title: readTitle(input) }
      : { thread: null, title: null };
  },
  handoffOpening,
  readHandoff: (prompt) => {
    const [, thread, covered] = handoffWithinThread.exec(withoutWrapper(prompt)) ?? [];

    return thread === undefined || covered === undefined ? null : { thread, covered };
  },
};
