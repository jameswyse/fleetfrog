import { toolFailure } from "../toolFailure.ts";
import { appArguments } from "./appArguments.ts";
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

      return {
        text,
        sender: sentBy === "agent" ? sender : null,
        message: thread === null ? null : text,
      };
    }
  }

  return { text: prompt, sender: null, message: null };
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

export const handoffOpenings = apps.map(({ handoffOpening }) => handoffOpening);

export function readHandoff(prompt: string) {
  for (const app of apps) {
    const handoff = app.readHandoff(prompt);

    if (handoff !== null) {
      return { thread: threadKey(app, handoff.thread), covered: handoff.covered };
    }
  }

  return null;
}

const offeredTools = apps.flatMap((app) =>
  [...app.tools, ...app.sends].map((tool) => ({
    app,
    tool,
    direct: `mcp__${app.server}__${tool}`,
    scripted: `mcp__${app.server.replaceAll("-", "_")}__${tool}`,
  })),
);

export const appToolNames = offeredTools.flatMap(({ direct, scripted, tool, app }) =>
  app.sends.includes(tool) ? [direct, scripted, tool] : [direct],
);

export const scriptTool = "exec";
export const scriptedAppCall = offeredTools.map(({ tool }) => tool).join("|");

export const stringOrComment =
  /"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\[^])*`?|\/\/.*|\/\*(?:[^]*?\*\/|[^]*)/g;

interface RecordedCall {
  readonly name: string;
  readonly input: string;
  readonly result: string;
}

const incompleteResult =
  /^(?:Script (?:running with cell ID|terminated)|The user doesn't want to proceed with this tool use|User rejected tool use|\[Request interrupted by user)/;

export function readAppCalls({ name, input, result }: RecordedCall): readonly AppFacts[] {
  const fromScript = name === scriptTool;

  const calls = appArguments(input, fromScript ? null : name).flatMap((call) => {
    const offered = offeredTools.find(
      ({ direct, scripted, tool }) =>
        call.name === direct || call.name === scripted || call.name === tool,
    );

    if (
      !offered ||
      (offered.app.sends.includes(offered.tool) &&
        "helper" in call &&
        call.helper !== offered.app.helper)
    ) {
      return [];
    }

    return [{ call, offered }];
  });

  const byTool = Map.groupBy(calls, ({ offered }) => offered);
  const output = fromScript ? result.replaceAll('\\"', '"') : result;

  return calls.flatMap(({ call, offered }) => {
    const { app, tool } = offered;

    if (app.sends.includes(tool)) {
      if (call.conditional || incompleteResult.test(result) || toolFailure(result) !== null) {
        return [];
      }
    } else if (fromScript && input.split(call.name).length !== 2) {
      return [];
    }

    const facts = app.readCall({
      tool,
      args: call.args,
      repeated: byTool.get(offered)?.length !== 1,
      result: output,
    });

    return [{ ...facts, thread: facts.thread === null ? null : threadKey(app, facts.thread) }];
  });
}
