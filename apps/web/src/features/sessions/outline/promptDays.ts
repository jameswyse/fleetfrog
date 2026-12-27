import { Array } from "effect";

import { dayOf } from "../sessionsView.ts";

import type { DateTime } from "effect";

import type { PromptTotals, SessionOutline } from "@fleetfrog/protocol/domain/history";

import type { SentPrompt } from "../promptSender.ts";

export type StartedSession = SessionOutline["started"][number];

export interface ListedPrompt extends SentPrompt {
  readonly ordinal: number;
  readonly number: number | null;
  readonly replyOutcome?: "failed" | "interrupted";
  readonly at: string | null;
  readonly text: string;
  readonly started: ReadonlyArray<StartedSession>;
}

type PromptRow =
  | { readonly kind: "prompt"; readonly prompt: ListedPrompt }
  | { readonly kind: "agents"; readonly prompts: Array.NonEmptyReadonlyArray<ListedPrompt> };

interface PromptDay {
  readonly date: string | null;
  readonly prompts: Array.NonEmptyReadonlyArray<ListedPrompt>;
}

const isRecorded = ({ number }: ListedPrompt) => number !== null;

const mostWithoutDays = 30;

export const openingText = (prompts: SessionOutline["prompts"]) =>
  prompts.length === 0 ? "No prompt recorded" : "Before the first prompt";

export function listPrompts(
  { prompts, started }: Pick<SessionOutline, "prompts" | "started">,
  totals: PromptTotals | null,
): ReadonlyArray<ListedPrompt> {
  const byPrompt = Map.groupBy(started, ({ prompt }) => prompt);
  const [first] = totals ?? [];

  const opening =
    first?.ordinal === 0 && prompts[0]?.ordinal !== 0
      ? [
          {
            ordinal: 0,
            number: null,
            at: null,
            fromAgent: false,
            text: openingText(prompts),
            started: [],
          },
        ]
      : [];

  return [
    ...opening,
    ...prompts.map((prompt, index) => ({
      ...prompt,
      number: index + 1,
      started: byPrompt.get(prompt.ordinal) ?? [],
    })),
  ];
}

function splitDays(prompts: ReadonlyArray<ListedPrompt>, zone: DateTime.TimeZone) {
  const days: Array<{ date: string | null; prompts: Array.NonEmptyArray<ListedPrompt> }> = [];

  for (const prompt of prompts) {
    const day = days.at(-1);
    const date = dayOf(prompt.at, zone) ?? day?.date ?? null;

    if (day === undefined || (day.date !== null && day.date !== date)) {
      days.push({ date, prompts: [prompt] });
    } else {
      day.date = date;
      day.prompts.push(prompt);
    }
  }

  return days;
}

type OwnPrompt = ListedPrompt & { readonly number: number };

export const isOwn = (prompt: ListedPrompt): prompt is OwnPrompt =>
  prompt.number !== null && !prompt.fromAgent && prompt.sender === undefined;

export function ownPrompts(prompts: ReadonlyArray<ListedPrompt>) {
  const own = prompts.filter(isOwn);

  return own.length === prompts.filter(isRecorded).length ? [] : own;
}

function foldAgents(prompts: ReadonlyArray<ListedPrompt>) {
  const rows: Array<PromptRow> = [];
  let run: Array<ListedPrompt> = [];

  const endRun = () => {
    if (run.length > 1 && Array.isReadonlyArrayNonEmpty(run)) {
      rows.push({ kind: "agents", prompts: run });
    } else {
      rows.push(...run.map((prompt) => ({ kind: "prompt" as const, prompt })));
    }

    run = [];
  };

  for (const prompt of prompts) {
    if (prompt.fromAgent && prompt.number !== 1) {
      run.push(prompt);
    } else {
      endRun();
      rows.push({ kind: "prompt", prompt });
    }
  }

  endRun();

  return rows;
}

export function promptDays(prompts: ReadonlyArray<ListedPrompt>, zone: DateTime.TimeZone | null) {
  const days: ReadonlyArray<PromptDay> =
    zone !== null && prompts.filter(isRecorded).length > mostWithoutDays
      ? splitDays(prompts, zone)
      : Array.isReadonlyArrayNonEmpty(prompts)
        ? [{ date: null, prompts }]
        : [];

  const folds = prompts.some((prompt) => isRecorded(prompt) && !prompt.fromAgent);

  return days.map(({ date, prompts: sent }) => ({
    key: `day-${(sent.find(isRecorded) ?? sent[0]).ordinal}`,
    date,
    count: sent.filter(isRecorded).length,
    prompts: sent,
    rows: folds ? foldAgents(sent) : sent.map((prompt): PromptRow => ({ kind: "prompt", prompt })),
  }));
}
