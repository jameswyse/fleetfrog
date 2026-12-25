import { t3Code } from "./t3Code.ts";

import type { AppFacts, SessionApp } from "./sessionApp.ts";

const apps: readonly SessionApp[] = [t3Code];

const withoutAnchor = ({ source }: RegExp) => source.replace(/^\^/, "");

export const wrapperOpenings = apps.map(({ wrapper }) => withoutAnchor(wrapper.before));
export const wrapperClosings = apps.map(({ wrapper }) => wrapper.after.source);
export const appNotes = apps.flatMap(({ notes }) => notes.map(withoutAnchor));
export const agentNotes = apps.flatMap(({ sentByAgent }) => sentByAgent.map(withoutAnchor));

export const threadKey = ({ server }: SessionApp, thread: string) => `${server}:${thread}`;

export function readAppPrompt(prompt: string) {
  for (const app of apps) {
    const unwrapped = app.unwrap(prompt);

    if (unwrapped !== null) {
      const { text, sentBy, thread } = unwrapped;
      const sender = thread === null ? app.server : threadKey(app, thread);

      return { text, sender: sentBy === "agent" ? sender : null };
    }
  }

  return { text: prompt, sender: null };
}

export function readSender(prompt: string) {
  for (const app of apps) {
    const { name, wrapper, sentByAgent, sentByApp } = app;
    const request = prompt.replace(wrapper.before, "");
    const opensWith = (notes: readonly RegExp[]) => notes.some((note) => note.test(request));

    if (opensWith(sentByApp)) {
      return { kind: "app" as const, app: name };
    }

    if (opensWith(sentByAgent)) {
      const thread = app.unwrap(prompt)?.thread ?? null;

      return {
        kind: "agent" as const,
        app: name,
        thread: thread === null ? null : threadKey(app, thread),
      };
    }
  }

  return null;
}

export function isAgentMessage(prompt: string) {
  return apps.some(({ wrapper, sentByAgent }) => {
    const request = prompt.replace(wrapper.before, "");

    return sentByAgent.some((opening) => opening.test(request));
  });
}

export function withoutPlaceholder(title: string | null) {
  return title !== null && apps.some(({ placeholderTitle }) => placeholderTitle.test(title))
    ? null
    : title;
}

const offeredTools = apps.flatMap((app) =>
  app.tools.map((tool) => {
    const scriptedName = `mcp__${app.server.replaceAll("-", "_")}__${tool}`;

    return {
      app,
      tool,
      name: `mcp__${app.server}__${tool}`,
      scriptedName,
      scripted: new RegExp(
        `${RegExp.escape(scriptedName)}\\s*\\((?:\\s*(\\{[^{}]*\\})\\s*(?:,\\s*)?\\))?`,
      ),
    };
  }),
);

export const appToolNames = offeredTools.map(({ name }) => name);
export const scriptTool = "exec";
export const scriptedAppCall = `(${offeredTools.map(({ scriptedName }) => scriptedName).join("|")})\\s*\\(`;

export const stringOrComment =
  /"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\[^])*`?|\/\/.*|\/\*(?:[^]*?\*\/|[^]*)/g;

interface RecordedCall {
  readonly name: string;
  readonly input: string;
  readonly result: string;
}

function callOf({ name, input, result }: RecordedCall, offered: (typeof offeredTools)[number]) {
  const { tool, scripted, scriptedName } = offered;

  if (name === offered.name) {
    return { tool, input, result };
  }

  if (name !== scriptTool || input.split(scriptedName).length !== 2) {
    return null;
  }

  const call = scripted.exec(input.replace(stringOrComment, (text) => " ".repeat(text.length)));

  if (call === null) {
    return null;
  }

  const { index, 0: made, 1: argument = "" } = call;
  const start = index + made.indexOf("{");

  return {
    tool,
    input: input.slice(start, start + argument.length),
    result: result.replaceAll('\\"', '"'),
  };
}

export function readAppCalls(recorded: RecordedCall): readonly AppFacts[] {
  return offeredTools.flatMap((offered) => {
    const call = callOf(recorded, offered);

    if (call === null) {
      return [];
    }

    const { thread, title } = offered.app.readCall(call);

    return [{ thread: thread === null ? null : threadKey(offered.app, thread), title }];
  });
}
