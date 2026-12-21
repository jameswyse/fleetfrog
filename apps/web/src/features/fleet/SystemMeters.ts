import { formatLoad, percent } from "../settings/fleet/systemFormat.ts";

import type { Html } from "effect/ui/html";

import type { SystemUsage } from "@fleetfrog/protocol/domain/machine";

const usageFills = [
  { from: 0.9, fill: "fill-danger", softFill: "fill-danger/40", soft: "bg-danger/40" },
  { from: 0.8, fill: "fill-changes", softFill: "fill-changes/40", soft: "bg-changes/40" },
  { from: 0, fill: "fill-clean", softFill: "fill-clean/40", soft: "bg-clean/40" },
] as const;

interface Purgeable {
  readonly amount: string;
  readonly share: number;
}

const clamp = (share: number) => Math.min(1, Math.max(0, share));

const usageFill = (share: number) => usageFills.find(({ from }) => share >= from) ?? usageFills[2];

function Bar<M>(
  h: Html.H<M>,
  {
    share,
    purgeableShare,
    className,
  }: {
    readonly share: number;
    readonly purgeableShare: number;
    readonly className: string;
  },
) {
  const { fill, softFill } = usageFill(share);
  const total = share + purgeableShare;
  const visible = Math.min(1, total);
  const fillWidth = total === 0 ? 0 : (visible * share * 100) / total;
  const softWidth = total === 0 ? 0 : (visible * purgeableShare * 100) / total;

  return h.div
    .attr("aria-hidden", "true")
    .class(`h-1.5 overflow-hidden rounded-full bg-line ${className}`)
    .children(
      h.svg
        .attrs({ viewBox: "0 0 100 1", preserveAspectRatio: "none" })
        .class("block h-full w-full")
        .children(
          h.rect.attrs({ x: "0", y: "0", width: String(fillWidth), height: "1" }).class(fill),
          h.rect
            .attrs({
              x: String(fillWidth),
              y: "0",
              width: String(softWidth),
              height: "1",
            })
            .class(softFill),
        ),
    );
}

function PurgeableKey<M>(
  h: Html.H<M>,
  {
    purgeable,
    share,
  }: {
    readonly purgeable: Purgeable;
    readonly share: number;
  },
) {
  return h.p
    .class("mt-1.5 flex items-center gap-1.5 text-xs text-ink-muted")
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(`size-2 shrink-0 rounded-full ${usageFill(share).soft}`),
      `${purgeable.amount} purgeable, which macOS frees when needed`,
    );
}

export function UsageBar<M>(
  h: Html.H<M>,
  {
    used,
    total,
    usedShare,
    purgeable = null,
  }: {
    readonly used: string;
    readonly total: string;
    readonly usedShare: number;
    readonly purgeable?: Purgeable | null;
  },
) {
  const share = clamp(usedShare);

  return h.div.children(
    h.div
      .class("flex items-baseline justify-between gap-3")
      .children(
        h.span.children(used, " ", h.span.class("text-ink-muted").children(`of ${total}`)),
        h.span.class("text-ink-muted tabular-nums").children(`${percent.format(share)} used`),
      ),
    Bar(h, { share, purgeableShare: purgeable?.share ?? 0, className: "mt-1.5" }),
    purgeable !== null && PurgeableKey(h, { purgeable, share }),
  );
}

export function UsageMeter<M>(
  h: Html.H<M>,
  {
    usedShare,
    description,
    purgeableShare = 0,
  }: {
    readonly usedShare: number;
    readonly description: string;
    readonly purgeableShare?: number;
  },
) {
  const share = clamp(usedShare);

  return h.div
    .attr("title", description)
    .class("flex items-center gap-2")
    .children(
      Bar(h, { share, purgeableShare, className: "w-16 shrink-0" }),
      h.span.class("tabular-nums").children(percent.format(share)),
      h.span.class("sr-only").children(`, ${description}`),
    );
}

const loadLevels = [
  { level: "light", below: 0.7, tone: "border-clean/30 bg-clean/10 text-clean" },
  { level: "busy", below: 1, tone: "border-changes/30 bg-changes-soft text-changes" },
  {
    level: "overloaded",
    below: Number.POSITIVE_INFINITY,
    tone: "border-danger/30 bg-danger-soft text-danger",
  },
] as const;

export function LoadPills<M>(
  h: Html.H<M>,
  {
    loadAverage,
    cores,
    labels,
  }: {
    readonly loadAverage: SystemUsage["loadAverage"];
    readonly cores: number;
    readonly labels: "Labelled" | "Bare";
  },
) {
  const [one, five, fifteen] = loadAverage;

  const windows = [
    ["1 min", one],
    ["5 min", five],
    ["15 min", fifteen],
  ] as const;

  return h.ul.class(`flex gap-1.5 ${labels === "Labelled" ? "flex-wrap" : ""}`).children(
    windows.map(([window, load]) => {
      const { level, tone } =
        loadLevels.find(({ below }) => load / Math.max(1, cores) < below) ?? loadLevels[2];

      return h.li
        .key(window)
        .attr("title", `${window}: ${formatLoad(load)} across ${cores} processors, ${level}`)
        .class(`inline-flex items-baseline gap-1.5 rounded-full border px-2 py-px text-xs ${tone}`)
        .children(
          h.span.class(labels === "Labelled" ? "opacity-75" : "sr-only").children(window),
          h.span.class("font-medium tabular-nums").children(formatLoad(load)),
          h.span.class("sr-only").children(`, ${level}`),
        );
    }),
  );
}
