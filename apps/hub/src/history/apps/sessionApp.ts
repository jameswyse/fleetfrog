import type { AppArguments } from "./appArguments.ts";

interface AppPrompt {
  readonly text: string;
  readonly sentBy: "person" | "agent";
  readonly thread: string | null;
}

interface AppCall {
  readonly tool: string;
  readonly args: AppArguments | null;
  readonly result: string;
  readonly repeated: boolean;
}

export interface AppFacts {
  readonly messages?: readonly string[];
  readonly thread: string | null;
  readonly title: string | null;
}

interface AppHandoff {
  readonly thread: string;
  readonly covered: string;
}

export interface SessionApp {
  readonly name: string;
  readonly server: string;
  readonly helper: string;
  readonly tools: readonly string[];
  readonly sends: readonly string[];
  readonly wrapper: { readonly before: RegExp; readonly after: RegExp };
  readonly placeholderTitle: RegExp;
  readonly notes: readonly RegExp[];
  readonly sentByAgent: readonly RegExp[];
  readonly sentByApp: readonly RegExp[];
  readonly unwrap: (prompt: string) => AppPrompt | null;
  readonly readCall: (call: AppCall) => AppFacts;
  readonly handoffOpening: string;
  readonly readHandoff: (prompt: string) => AppHandoff | null;
}
