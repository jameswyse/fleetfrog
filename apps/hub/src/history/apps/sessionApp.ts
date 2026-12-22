export interface AppPrompt {
  readonly text: string;
  readonly sentBy: "person" | "agent";
  readonly thread: string | null;
}

export interface AppCall {
  readonly tool: string;
  readonly input: string | null;
  readonly result: string;
}

export interface AppFacts {
  readonly thread: string | null;
  readonly title: string | null;
}

export interface SessionApp {
  readonly server: string;
  readonly tools: readonly string[];
  readonly unwrap: (prompt: string) => AppPrompt | null;
  readonly readCall: (call: AppCall) => AppFacts;
}
