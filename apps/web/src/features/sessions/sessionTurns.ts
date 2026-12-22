import type { ConversationEntry, SessionOutline } from "@fleetfrog/protocol/domain/history";

export type Message = Extract<ConversationEntry, { kind: "user" | "assistant" }>;
export type Step = Exclude<ConversationEntry, Message>;

export type Block =
  | { readonly kind: "message"; readonly message: Message }
  | { readonly kind: "steps"; readonly steps: readonly [Step, ...Step[]] };

export interface Turn {
  readonly start: number;
  readonly prompt: Message | null;
  readonly blocks: ReadonlyArray<Block>;
}

const furthestPrompt = 150;
const leadIn = 20;

const isMessage = (entry: ConversationEntry): entry is Message =>
  entry.kind === "user" || entry.kind === "assistant";

const sameGroup = (left: Step, right: Step) => (left.kind === "setup") === (right.kind === "setup");

export function sessionTurns(entries: ReadonlyArray<ConversationEntry>): ReadonlyArray<Turn> {
  const turns: Array<{ start: number; prompt: Message | null; blocks: Array<Block> }> = [];

  const shownWithCall = new Set(
    entries.map((entry) => (entry.kind === "call" ? entry.result : null)),
  );

  for (const entry of entries) {
    if (entry.kind === "result" && shownWithCall.has(entry.ordinal)) {
      continue;
    }

    if (isMessage(entry) && entry.kind === "user") {
      turns.push({ start: entry.ordinal, prompt: entry, blocks: [] });
      continue;
    }

    const turn = turns.at(-1) ?? { start: entry.ordinal, prompt: null, blocks: [] };

    if (turns.length === 0) {
      turns.push(turn);
    }

    const { blocks } = turn;
    const last = blocks.at(-1);

    if (isMessage(entry)) {
      blocks.push({ kind: "message", message: entry });
    } else if (last?.kind === "steps" && sameGroup(last.steps[0], entry)) {
      blocks[blocks.length - 1] = { kind: "steps", steps: [...last.steps, entry] };
    } else {
      blocks.push({ kind: "steps", steps: [entry] });
    }
  }

  return turns;
}

export function shows(step: Step, ordinal: number) {
  return step.ordinal === ordinal || (step.kind === "call" && step.result === ordinal);
}

export function anchorOf(turns: ReadonlyArray<Turn>, ordinal: number) {
  const anchors = turns.flatMap(({ prompt, blocks }) => [
    ...(prompt === null ? [] : [{ anchor: prompt.ordinal, holds: prompt.ordinal === ordinal }]),
    ...blocks.map((block) =>
      block.kind === "message"
        ? { anchor: block.message.ordinal, holds: block.message.ordinal === ordinal }
        : {
            anchor: block.steps[0].ordinal,
            holds: block.steps.some((step) => shows(step, ordinal)),
          },
    ),
  ]);

  return (
    anchors.find(({ holds }) => holds) ??
    anchors.findLast(({ anchor }) => anchor <= ordinal) ??
    anchors[0]
  )?.anchor;
}

export function promptAt(prompts: SessionOutline["prompts"], ordinal: number) {
  return prompts.findLastIndex((prompt) => prompt.ordinal <= ordinal);
}

export function startFor(prompts: SessionOutline["prompts"], ordinal: number) {
  const prompt = prompts[promptAt(prompts, ordinal)]?.ordinal ?? 0;

  return ordinal - prompt <= furthestPrompt ? prompt : ordinal - leadIn;
}
