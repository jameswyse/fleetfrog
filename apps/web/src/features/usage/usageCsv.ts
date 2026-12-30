import { totalTokens } from "@fleetfrog/protocol/domain/usage";

import { groupingLabels, groupName } from "./usageLabels.ts";
import { groupKey, sortGroups } from "./usageView.ts";

import type { UsageSort } from "@fleetfrog/protocol/domain/preferences";
import type { UsageTotal, UsageGroup } from "@fleetfrog/protocol/domain/usage";

import type { UsageNames } from "./usageLabels.ts";
import type { UsagePeriod } from "./usageView.ts";

const amounts = {
  Sessions: ({ sessions }) => sessions,
  "Input tokens": ({ input }) => input,
  "Cache read tokens": ({ cacheRead }) => cacheRead,
  "Cache write tokens": ({ cacheWrite }) => cacheWrite,
  "Output tokens": ({ output }) => output,
  "Reasoning tokens": ({ reasoning }) => reasoning,
  "Total tokens": totalTokens,
  "Tokens with no price": ({ unpriced }) => unpriced,
  "Estimated cost (USD)": ({ cost }) => cost,
  "Cache savings (USD)": ({ cacheSaving }) => cacheSaving,
  "Cache hit rate (%)": ({ cacheHitRate }) => (cacheHitRate === null ? null : cacheHitRate * 100),
} satisfies Record<string, (total: UsageTotal) => number | null>;

const byteOrderMark = "\uFEFF";
const startsFormula = /^[=+\-@\t\r]/u;

function textCell(text: string) {
  const plain = startsFormula.test(text) ? `'${text}` : text;

  return `"${plain.replaceAll('"', '""')}"`;
}

export function usageCsv(
  period: UsagePeriod,
  options: {
    readonly names: UsageNames;
    readonly sort: UsageSort;
    readonly ascending: boolean;
  },
) {
  const { by, from, to, groups, total } = period;
  const { names, sort, ascending } = options;
  const { label } = groupingLabels[by];
  const name = (id: string | null) => (by === "day" ? groupKey(id) : groupName(by, id, names));

  const extra = groups.find(({ id }) => id === "fast")?.extraForFast;

  const row = (title: string, figures: UsageTotal, premium?: UsageGroup["extraForFast"]) => [
    textCell(title),
    ...Object.values(amounts).map((amount) => amount(figures) ?? ""),
    ...(by === "speed" ? [premium ?? ""] : []),
  ];

  const lines = [
    [label, ...Object.keys(amounts), ...(by === "speed" ? ["Extra for fast (USD)"] : [])].map(
      textCell,
    ),
    ...sortGroups(groups, { sort, ascending, name }).map((group) =>
      row(name(group.id), group, group.extraForFast),
    ),
    row("Total", total, extra),
  ];

  return {
    name: `usage-by-${label.toLowerCase()}-${from}-to-${to}.csv`,
    text: byteOrderMark + lines.map((line) => line.join(",") + "\r\n").join(""),
  };
}
