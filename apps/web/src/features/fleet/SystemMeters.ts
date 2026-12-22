import { formatLoad, percent } from "./systemFormat.ts";

import type { Html } from "effect/ui/html";

import type { SystemUsage } from "@fleetfrog/protocol/domain/machine";

const usageFills = [
  { from: 0.9, fill: "fill-danger", softFill: "fill-danger/40", soft: "bg-danger/40" },
  { from: 0.8, fill: "fill-changes", softFill: "fill-changes/40", soft: "bg-changes/40" },
  { from: 0, fill: "fill-clean", softFill: "fill-clean/40", soft: "bg-clean/40" },
] as const;

type UsageFill = (typeof usageFills)[number];

export const normalFill: UsageFill = usageFills[2];

interface Purgeable {
  readonly amount: string;
  readonly share: number;
}

const usageFill = (share: number) => usageFills.find(({ from }) => share >= from) ?? normalFill;

function Bar<M>(
  h: Html.H<M>,
  {
    share,
    purgeableShare = 0,
    fill: { fill, softFill },
    className,
  }: {
    readonly share: number;
    readonly purgeableShare?: number;
    readonly fill: UsageFill;
    readonly className: string;
  },
) {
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
  return h.div.children(
    h.div
      .class("flex items-baseline justify-between gap-3")
      .children(
        h.span.children(used, " ", h.span.class("text-ink-muted").children(`of ${total}`)),
        h.span.class("text-ink-muted tabular-nums").children(`${percent.format(usedShare)} used`),
      ),
    Bar(h, {
      share: usedShare,
      purgeableShare: purgeable?.share ?? 0,
      fill: usageFill(usedShare),
      className: "mt-1.5",
    }),
    purgeable !== null && PurgeableKey(h, { purgeable, share: usedShare }),
  );
}

export function CpuBar<M>(h: Html.H<M>, { usedShare }: { readonly usedShare: number }) {
  return h.div.children(
    h.span.class("tabular-nums").children(`${percent.format(usedShare)} used`),
    Bar(h, { share: usedShare, fill: normalFill, className: "mt-1.5" }),
  );
}

export function UsageMeter<M>(
  h: Html.H<M>,
  {
    usedShare,
    description,
    purgeableShare = 0,
    fill = usageFill(usedShare),
  }: {
    readonly usedShare: number;
    readonly description: string;
    readonly purgeableShare?: number;
    readonly fill?: UsageFill;
  },
) {
  return h.div
    .attr("title", description)
    .class("flex items-center gap-2")
    .children(
      Bar(h, { share: usedShare, purgeableShare, fill, className: "w-16 shrink-0" }),
      h.span.class("tabular-nums").children(percent.format(usedShare)),
      h.span.class("sr-only").children(`, ${description}`),
    );
}

export function Gauge<M>(
  h: Html.H<M>,
  {
    share,
    problem,
    className = "",
  }: { readonly share: number; readonly problem: boolean; readonly className?: string },
) {
  return h.svg
    .attrs({ viewBox: "0 0 100 1", preserveAspectRatio: "none", "aria-hidden": "true" })
    .class("block h-1.75 w-full rounded-xs bg-chip " + className)
    .children(
      h.rect
        .attrs({ width: String(share * 100), height: "1" })
        .class(problem ? "fill-danger" : "fill-clean"),
      ["25", "50", "75"].map((x) =>
        h.line
          .key(x)
          .attrs({ x1: x, x2: x, y1: "0", y2: "1" })
          .class("stroke-surface stroke-1 [vector-effect:non-scaling-stroke]"),
      ),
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
  }: {
    readonly loadAverage: SystemUsage["loadAverage"];
    readonly cores: number;
  },
) {
  const [one, five, fifteen] = loadAverage;

  const windows = [
    ["1 min", one],
    ["5 min", five],
    ["15 min", fifteen],
  ] as const;

  return h.ul.class("grid grid-cols-3 gap-1.5").children(
    windows.map(([window, load]) => {
      const { level, tone } =
        loadLevels.find(({ below }) => load / Math.max(1, cores) < below) ?? loadLevels[2];

      return h.li
        .key(window)
        .attr("title", `${window}: ${formatLoad(load)} across ${cores} processors, ${level}`)
        .class(`flex flex-col items-center rounded-md border px-1 py-0.5 text-xs ${tone}`)
        .children(
          h.span.class("opacity-75").children(window),
          h.span.class("font-medium tabular-nums").children(formatLoad(load)),
          h.span.class("sr-only").children(`, ${level}`),
        );
    }),
  );
}
