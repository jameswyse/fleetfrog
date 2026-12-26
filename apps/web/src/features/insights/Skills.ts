import { plural } from "#/ui/plural.ts";

import { agentName, groupName } from "../usage/usageLabels.ts";
import { ComparisonTable } from "./ComparisonTable.ts";
import { example } from "./measures.ts";

import type { SkillInsight } from "@fleetfrog/protocol/domain/insights";

import type { UsageNames } from "../usage/usageLabels.ts";
import type { ReportView } from "./measures.ts";

type Order = "characters" | "loads" | "repeats" | "latest";

const columns = [
  "Loads",
  "Conversations",
  "Repeats",
  "Latest size",
  "Per conversation",
  "Total characters",
];

const number = (value: number | null) => (value === null ? "Unknown" : value.toLocaleString());
const signed = new Intl.NumberFormat(undefined, { signDisplay: "always" });

export function Skills<M>(
  h: ReportView<M>,
  model: {
    skills: readonly SkillInsight[];
    names: UsageNames;
    order: Order;
    all: boolean;
    onSort: (by: Order) => M;
    onToggle: M;
  },
) {
  const { names, order, skills } = model;

  const manyMachines =
    new Set(skills.flatMap(({ sources }) => sources.map(({ machine }) => machine))).size > 1;

  const sortValue = (item: SkillInsight) =>
    order === "latest" ? (item.latest ?? item.minimum) : item[order];

  const rows = skills.toSorted(
    (a, b) =>
      (sortValue(b) ?? -1) - (sortValue(a) ?? -1) ||
      b.loads - a.loads ||
      a.skill.localeCompare(b.skill),
  );

  const sort = (label: string, by: Order) => ({
    label,
    active: order === by,
    message: model.onSort(by),
  });

  const metric = (
    label: string,
    value: ReturnType<typeof example<M>>,
    detail?: string | null,
    display = "",
  ) =>
    h.div
      .class("flex flex-col min-w-0 wrap-anywhere @min-[52rem]:items-end " + display)
      .children(
        h.span.class("text-xs text-ink-muted @min-[52rem]:sr-only").children(label),
        h.span.class("inline-flex min-h-7 items-center font-medium").children(value),
        detail && h.span.class("text-xs text-ink-muted").children(detail),
      );

  function skillSources({ sources }: SkillInsight) {
    const labels = sources.map(({ agent, machine, loads }) =>
      [
        agentName(agent),
        manyMachines && groupName("machine", machine, names),
        sources.length > 1 && plural(loads, "load"),
      ]
        .filter(Boolean)
        .join(" · "),
    );

    if (labels.length === 1) {
      return h.p.class("text-xs text-ink-muted").children(labels[0]);
    }

    return h.details.class("text-xs text-ink-muted").children(
      h.summary
        .class("cursor-pointer py-1 hover:underline")
        .children(plural(labels.length, "source")),
      labels.map((label, index) => h.p.key(String(index)).children(label)),
    );
  }

  function row(item: SkillInsight) {
    const {
      skill,
      loads,
      conversations,
      measured,
      additions,
      addedCharacters,
      characters,
      average,
      latest,
      minimum,
      first,
      repeats,
      compacted,
      unknown,
    } = item;

    const change =
      latest !== null && first !== null && latest !== first
        ? signed.format(latest - first) + " from first"
        : null;

    const detail = [
      compacted > 0 && number(compacted) + " after compaction",
      unknown > 0 && number(unknown) + " unknown",
    ]
      .filter(Boolean)
      .join(" · ");

    return h.li
      .key("skill-" + skill)
      .class(
        "grid grid-cols-3 @max-[17rem]:grid-cols-1 gap-x-3 gap-y-2 border-t border-line px-4 py-3 @min-[52rem]:grid-cols-subgrid @min-[52rem]:col-span-full @min-[52rem]:items-center @min-[52rem]:gap-x-5",
      )
      .children(
        h.div
          .class("col-span-full min-w-0 wrap-anywhere @min-[52rem]:col-span-1")
          .children(
            h.h3.class("font-medium").children(skill),
            skillSources(item),
            additions > 0 &&
              h.p
                .class("mt-1 text-xs text-ink-muted")
                .children(
                  "Added again by Claude Code " +
                    plural(additions, "time") +
                    " · " +
                    plural(addedCharacters, "character"),
                ),
          ),
        metric(
          "Loads",
          example(h, number(loads), repeats === 0 ? item.example : null, `Open a load of ${skill}`),
        ),
        metric("Conversations", number(conversations), null, "@max-[52rem]:hidden"),
        metric(
          "Repeats",
          example(
            h,
            number(repeats),
            repeats > 0 ? item.example : null,
            `Open a repeat load of ${skill}`,
          ),
          detail,
          "@max-[52rem]:hidden",
        ),
        characters === null
          ? h.span
              .class(
                "self-center text-sm text-ink-muted @min-[23rem]:col-span-full @min-[52rem]:col-span-3 @min-[52rem]:text-right",
              )
              .children("Text size unknown")
          : [
              metric(
                "Latest size",
                latest === null && minimum !== null
                  ? "At least " + number(minimum)
                  : number(latest),
                change,
              ),
              metric("Per conversation", number(average), null, "@max-[52rem]:hidden"),
              metric(
                "Total text",
                measured < loads ? "At least " + number(characters) : number(characters),
                measured < loads ? `${number(measured)} of ${number(loads)} measured` : null,
              ),
            ],
        repeats > 0 &&
          h.div
            .class(
              "col-span-full flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-ink-muted @min-[52rem]:hidden",
            )
            .children(
              example(h, plural(repeats, "repeat"), item.example, `Open a repeat load of ${skill}`),
              detail,
            ),
      );
  }

  return ComparisonTable(h, {
    title: "Skills",
    description:
      "Sizes are in characters. Totals include copies Claude Code adds again, but exclude reference files. Added copies don’t count as loads.",
    item: "Skill",
    columns,
    count: rows.length,
    items: (from, to) => rows.slice(from, to).map(row),
    all: model.all,
    onToggle: model.onToggle,
    sort: [
      sort("Text", "characters"),
      sort("Loads", "loads"),
      sort("Repeats", "repeats"),
      sort("Size", "latest"),
    ],
    empty: "No skill loads recorded for this selection.",
    note: "A repeat can follow a load before this period. From agent 1.3.0, Insights measures text from Claude Code’s Skill tool and counts skill slash commands. Grok Build file reads have no sizes. Grok Build and DeepSeek don’t report compactions.",
  });
}
