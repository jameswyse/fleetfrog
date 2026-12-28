import { ArrowRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { agentName, compactNumber, percent } from "../usage/usageLabels.ts";
import { type Change, change, compared, duration, failureRate, sampleSize } from "./measures.ts";

import type { Html } from "effect/ui/html";

import type { InsightsReport, SkillInsight } from "@fleetfrog/protocol/domain/insights";

interface Finding {
  readonly label: string;
  readonly name: string;
  readonly detail: string;
  readonly delta?: Change | null;
}

export function turnFindings({ current, previous }: InsightsReport, period: string) {
  const total = current.time.find((row) => row.by === "total");

  const before = new Map(
    previous.models.map((row) => [JSON.stringify([row.agent, row.model]), row]),
  );

  const slower = current.models
    .flatMap((row) => {
      const prior = before.get(JSON.stringify([row.agent, row.model]));

      if (
        !row.model ||
        !row.median ||
        !prior?.median ||
        row.timed < sampleSize ||
        prior.timed < sampleSize ||
        row.median <= prior.median
      ) {
        return [];
      }

      const delta = change("median", row.median, prior.median, period, duration);

      return row.median / prior.median >= 1.005
        ? [{ name: row.model, row, delta, increase: row.median - prior.median }]
        : [];
    })
    .toSorted((a, b) => b.increase - a.increase)[0];

  const most = current.models.toSorted((a, b) => b.count - a.count)[0];
  const findings: Finding[] = [];

  if (slower) {
    findings.push({
      label: "Longer median turn",
      name: slower.name,
      delta: slower.delta,
      detail: `${duration(slower.row.median)} · ${slower.delta?.text} · ${agentName(slower.row.agent)}`,
    });
  } else if (most) {
    findings.push({
      label: "Most turns",
      name: most.model ?? "Mixed or unknown",
      detail: `${plural(most.count, "turn")} · ${agentName(most.agent)}`,
    });
  }

  if (total && total.duration > 0) {
    findings.push({
      label: "Time in tools",
      name: duration(total.tools),
      detail: `${percent.format(total.tools / total.duration)} of turn time`,
    });
  }

  return findings;
}

export function toolFindings({ current: { tools } }: InsightsReport) {
  const longest = tools
    .filter((tool) => tool.timed >= sampleSize && tool.duration)
    .toSorted((a, b) => (b.duration ?? 0) - (a.duration ?? 0))[0];

  const most = tools.toSorted((a, b) => b.count - a.count)[0];

  const failure = tools
    .filter((tool) => tool.failed > 0 && tool.known >= sampleSize)
    .toSorted((a, b) => b.failed / b.known - a.failed / a.known || b.failed - a.failed)[0];

  const findings: Finding[] = [];

  if (longest) {
    findings.push({
      label: "Most time",
      name: longest.tool,
      detail: `${duration(longest.duration)} · ${plural(longest.timed, "timed call")} · ${agentName(longest.agent)}`,
    });
  } else if (most) {
    findings.push({
      label: "Most calls",
      name: most.tool,
      detail: `${plural(most.count, "call")} · ${agentName(most.agent)}`,
    });
  }

  if (failure) {
    findings.push({
      label: "Highest failure rate",
      name: failure.tool,
      detail: `${failureRate(failure)} · ${failure.failed.toLocaleString()} of ${failure.known.toLocaleString()} · ${agentName(failure.agent)}`,
    });
  }

  return findings;
}

export function skillFindings(skills: readonly SkillInsight[]) {
  const largest = skills.toSorted((a, b) => (b.characters ?? 0) - (a.characters ?? 0))[0];
  const most = skills.toSorted((a, b) => b.loads - a.loads)[0];
  const repeated = skills.toSorted((a, b) => b.repeats - a.repeats)[0];
  const findings: Finding[] = [];

  if (largest?.characters) {
    const coverage =
      largest.measured === largest.loads
        ? plural(largest.loads, "load")
        : `${largest.measured.toLocaleString()} of ${plural(largest.loads, "load")}`;

    findings.push({
      label: "Most measured text",
      name: largest.skill,
      detail: [
        `${compactNumber.format(largest.characters)} characters`,
        largest.loads > 0 && coverage,
        largest.additions > 0 && plural(largest.additions, "added copy", "added copies"),
      ]
        .filter(Boolean)
        .join(" · "),
    });
  } else if (most) {
    findings.push({ label: "Most loads", name: most.skill, detail: plural(most.loads, "load") });
  }

  if (repeated?.repeats) {
    findings.push({
      label: "Most repeats",
      name: repeated.skill,
      detail: plural(repeated.repeats, "repeat"),
    });
  }

  return findings;
}

export function ReportPreview<M>(
  h: Html.H<M>,
  {
    label,
    href,
    findings,
    failed,
    empty,
  }: { label: string; href: string; findings: Finding[] | null; failed: boolean; empty?: string },
) {
  const hasChange = findings?.some(({ delta }) => delta);
  const card = hasChange ? h.div : h.a.attr("href", href);

  return card
    .key(label)
    .class(
      "group relative flex min-w-0 flex-col rounded-xl border border-line bg-surface p-4 hover:border-accent sm:p-5",
    )
    .children(
      h.h2
        .class(
          "flex items-center justify-between gap-2 text-base font-semibold text-accent-text group-hover:underline",
        )
        .children(
          hasChange
            ? h.a.attr("href", href).class("after:absolute after:inset-0").children(label)
            : label,
          Icon(h, ArrowRight),
        ),
      h.div
        .class(
          "mt-3 flex min-h-[9.25rem] flex-1 flex-col justify-end gap-3 tabular-nums @max-[21rem]/page:min-h-[10.5rem]",
        )
        .children(
          !findings &&
            h.p
              .class("text-sm text-ink-muted")
              .children(failed ? "Preview unavailable" : "Loading…"),
          findings?.length === 0 && empty && h.p.class("text-sm text-ink-muted").children(empty),
          findings?.map(({ label: title, name, detail, delta }, i) =>
            h.div
              .key(title)
              .class(i ? "border-t border-line pt-3" : "")
              .children(
                h.p.class("text-[0.8125rem] text-ink-muted").children(title),
                h.p
                  .class("line-clamp-2 text-base font-semibold wrap-anywhere")
                  .attr("title", name)
                  .children(name),
                h.div
                  .class("text-[0.8125rem] text-ink-muted wrap-anywhere")
                  .children(compared(h, detail, delta ?? null)),
              ),
          ),
        ),
    );
}
