import { totalTokens } from "@fleetfrog/protocol/domain/usage";

import { groupingLabels, groupName } from "./usageLabels.ts";
import { groupKey, sortGroups } from "./usageView.ts";

import type { UsageGroup } from "@fleetfrog/protocol/domain/usage";

import type { UsageNames } from "./usageLabels.ts";
import type { UsagePeriod, UsageSort } from "./usageView.ts";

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
} satisfies Record<string, (group: UsageGroup) => number | null>;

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
  const { by, from, to, groups } = period;
  const { names, sort, ascending } = options;
  const { label } = groupingLabels[by];
  const name = (id: string | null) => (by === "day" ? groupKey(id) : groupName(by, id, names));

  const lines = [
    [label, ...Object.keys(amounts)].map(textCell),
    ...sortGroups(groups, { sort, ascending, name }).map((group) => [
      textCell(name(group.id)),
      ...Object.values(amounts).map((amount) => amount(group) ?? ""),
    ]),
  ];

  return {
    name: `usage-by-${label.toLowerCase()}-${from}-to-${to}.csv`,
    text: byteOrderMark + lines.map((line) => line.join(",") + "\r\n").join(""),
  };
}
