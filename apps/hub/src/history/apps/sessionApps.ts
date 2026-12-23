import { t3Code } from "./t3Code.ts";

import type { AppFacts, SessionApp } from "./sessionApp.ts";

const apps: readonly SessionApp[] = [t3Code];

const threadKey = ({ server }: SessionApp, thread: string) => `${server}:${thread}`;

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
        "g",
      ),
    };
  }),
);

export const appToolNames = offeredTools.map(({ name }) => name);
export const scriptTool = "exec";
export const scriptedAppCall = `(${offeredTools.map(({ scriptedName }) => scriptedName).join("|")})\\s*\\(`;

const stringOrComment =
  /"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\[^])*`?|\/\/.*|\/\*(?:[^]*?\*\/|[^]*)/g;

const runsCode = /^`[^]*\$\{/;

interface RecordedCall {
  readonly name: string;
  readonly input: string;
  readonly result: string;
}

function callsOf({ name, input, result }: RecordedCall, offered: (typeof offeredTools)[number]) {
  const { tool, scripted } = offered;

  if (name === offered.name) {
    return [{ tool, input, result }];
  }

  if (name !== scriptTool) {
    return [];
  }

  const code = input.replace(stringOrComment, (text) =>
    runsCode.test(text) ? text : " ".repeat(text.length),
  );

  const calls = Array.from(code.matchAll(scripted));
  const answer = calls.length === 1 ? result.replaceAll('\\"', '"') : "";

  return calls.map(({ index, 0: call, 1: argument = "" }) => {
    const start = index + call.indexOf("{");

    return { tool, input: input.slice(start, start + argument.length), result: answer };
  });
}

export function readAppCalls(call: RecordedCall): readonly AppFacts[] {
  return offeredTools.flatMap((offered) =>
    callsOf(call, offered).map((made) => {
      const { thread, title } = offered.app.readCall(made);

      return { thread: thread === null ? null : threadKey(offered.app, thread), title };
    }),
  );
}
