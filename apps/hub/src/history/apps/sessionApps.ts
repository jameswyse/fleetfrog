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
  app.tools.map((tool) => ({
    app,
    tool,
    name: `mcp__${app.server}__${tool}`,
    scripted: new RegExp(
      `${RegExp.escape(`mcp__${app.server.replaceAll("-", "_")}__${tool}`)}\\s*\\(\\s*(\\{[^}]*\\})`,
      "g",
    ),
  })),
);

export const appToolNames = offeredTools.map(({ name }) => name);
export const scriptTool = "exec";
export const appToolMention = offeredTools.map(({ tool }) => tool).join("|");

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

  if (name !== scriptTool || !input.includes(tool)) {
    return [];
  }

  const literal = Array.from(input.matchAll(scripted), ([, given]) => given ?? null);

  return literal.length > 0
    ? literal.map((given) => ({ tool, input: given, result: result.replaceAll('\\"', '"') }))
    : [{ tool, input: null, result }];
}

export function readAppCalls(call: RecordedCall): readonly AppFacts[] {
  return offeredTools.flatMap((offered) =>
    callsOf(call, offered).map((made) => {
      const { thread, title } = offered.app.readCall(made);

      return { thread: thread === null ? null : threadKey(offered.app, thread), title };
    }),
  );
}
