import { fields, literal } from "./appArguments.ts";

import type { SessionApp } from "./sessionApp.ts";

const instructions =
  "<t3_code_(?:orchestration_)?instructions>(?:[^<]|<(?!/?t3_code_(?:orchestration_)?instructions>))*</t3_code_(?:orchestration_)?instructions>\\s*";

const runtime = "<runtime_info>(?:[^<]|<(?!/?runtime_info>))*</runtime_info>\\s*";

const linking =
  "<pull_request_linking>(?:[^<]|<(?!/?pull_request_linking>))*</pull_request_linking>[^<]*";

const workspace = "<workspace_folders>(?:[^<]|<(?!/?workspace_folders>))*</workspace_folders>\\s*";
const endRequest = `</user_request>\\s*(?:${instructions}|${runtime}|${linking}|${workspace})*(?:</user_query>\\s*)?$`;

const wrapper = {
  before: new RegExp(
    "^(?:<timestamp>[^<]*</timestamp>\\s*)?(?:<user_query>\\s*)?" +
      `(?:${instructions}<user_request>|<user_request>(?=\\s*\\[T3 Code:|[\\s\\S]*${endRequest}))\\s*`,
  ),
  after: new RegExp(endRequest),
};

const placeholderTitle = /^T3 Code (?=\S*$)\S*?[0-9a-f]{8}/;

const agentNote =
  /^\[T3 Code: (?:the agent in T3 thread "([^"\s]{1,200})"(?: on linked environment "[^"\n]*")? sent this message, not the user\.(?: (?:[^"\]\r\n]|"[^"\r\n]*")*)?|this message came through T3 Code's tools, not from the user typing in this chat\.)\]\s*/;

const ownNotice =
  /^(?:Delegated task "[^\n]*" \[\w+\] in child thread |Update on pull request #\d+ \([^\s)]+\), which T3 Code is watching for you:|Pull request #\d+ \([^\s)]+\) was merged into |The thread you launched, \[[^\n]*\]\(t3-thread:\/\/[^\s)]+\), ended: )/;

const scheduleNote =
  /^\[T3 Code: scheduled task "[^"\n]*" sent this prompt, not the user typing in this chat\.\]\s*/;

const delegatedRole = /^(?:Act as the [a-z_-]{1,40} sub-agent for this task\.\n\n\s*)+/;

function withoutRole(message: string) {
  return message.replace(delegatedRole, "");
}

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

const sends = ["delegate_task", "t3_thread_send", "t3_thread_launch", "create_threads"];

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
  helper: "t3",
  tools: [...threadIn.keys()],
  sends,
  wrapper,
  placeholderTitle,
  notes: [agentNote, delegatedRole, scheduleNote],
  sentByAgent: [agentNote, delegatedRole, ownNotice],
  sentByApp: [ownNotice, scheduleNote],
  unwrap: (prompt) => {
    const request = withoutWrapper(prompt);
    const [note = "", thread = null] = agentNote.exec(request) ?? [];
    const message = request.slice(note.length);
    const text = withoutRole(message);

    if (text !== request) {
      return { text, sentBy: "agent", thread };
    }

    const typed = request.replace(scheduleNote, "");

    return typed === prompt ? null : { text: typed, sentBy: "person", thread: null };
  },
  readCall: ({ tool, args, result, repeated }) => {
    if (sends.includes(tool)) {
      if (/^tool call error:|"isError":\s*true/.test(result)) {
        return { thread: null, title: null };
      }

      if (tool === "t3_thread_send") {
        const fresh = args?.get("freshContext");

        if (
          literal(args?.get("mode")) === "steer" ||
          !(
            (!repeated && /"delivery":\s*"started"/.test(result)) ||
            (fresh?.type === "Literal" && fresh.value === true)
          )
        ) {
          return { thread: null, title: null };
        }
      }

      const threads = args?.get("threads");

      const messages =
        tool === "create_threads"
          ? threads?.type === "ArrayExpression"
            ? threads.elements.map((entry) => literal(fields(entry ?? undefined)?.get("prompt")))
            : []
          : [literal(args?.get(tool === "delegate_task" ? "task" : "message"))];

      return {
        thread: null,
        title: null,
        messages: messages
          .filter((message) => message !== null)
          .map((message) => withoutRole(message.trimStart())),
      };
    }

    if (takesThread.has(tool)) {
      return args === null || args.has("threadId")
        ? { thread: null, title: null }
        : { thread: onlyThread(tool, result), title: literal(args.get("title")) };
    }

    return { thread: onlyThread(tool, result), title: null };
  },
  handoffOpening,
  readHandoff: (prompt) => {
    const [, thread, covered] = handoffWithinThread.exec(withoutWrapper(prompt)) ?? [];

    return thread === undefined || covered === undefined ? null : { thread, covered };
  },
};
