interface AppPrompt {
  readonly text: string;
  readonly sentBy: "person" | "agent";
  readonly thread: string | null;
}

interface AppCall {
  readonly tool: string;
  readonly input: string;
  readonly result: string;
}

export interface AppFacts {
  readonly thread: string | null;
  readonly title: string | null;
}

export interface SessionApp {
  readonly name: string;
  readonly server: string;
  readonly tools: readonly string[];
  readonly wrapper: { readonly before: RegExp; readonly after: RegExp };
  readonly placeholderTitle: RegExp;
  readonly notes: readonly RegExp[];
  readonly sentByAgent: readonly RegExp[];
  readonly sentByApp: readonly RegExp[];
  readonly unwrap: (prompt: string) => AppPrompt | null;
  readonly readCall: (call: AppCall) => AppFacts;
}
