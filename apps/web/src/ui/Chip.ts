import type { Html } from "effect/ui/html";

const tones = {
  neutral: "border-line text-ink-muted",
  changes: "border-changes/30 bg-changes-soft text-changes",
  sync: "border-sync/30 bg-sync-soft text-sync",
  danger: "border-danger/30 bg-danger-soft text-danger",
  clean: "border-transparent text-clean",
} as const;

export type ChipTone = keyof typeof tones;

export function Chip<M>(h: Html.H<M>, tone: ChipTone) {
  return h.span.class(
    `inline-flex items-center rounded border px-1.5 py-px text-xs leading-5 font-medium whitespace-nowrap ${tones[tone]}`,
  );
}

export function PathText<M>(h: Html.H<M>, path: string) {
  return path.split("/").flatMap((part, i) => (i === 0 ? part : ["/", h.wbr, part]));
}
