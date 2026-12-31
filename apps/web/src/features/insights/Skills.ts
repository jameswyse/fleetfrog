import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";

import { agentName, groupName } from "../usage/usageLabels.ts";
import { ComparisonTable } from "./ComparisonTable.ts";
import { compared, difference, example } from "./measures.ts";

import type { SkillInsight } from "@fleetfrog/protocol/domain/insights";

import type { UsageNames } from "../usage/usageLabels.ts";
import type { ReportView } from "./measures.ts";

type Order = "characters" | "loads" | "repeats" | "latest";

const columns = [
  "Loads",
  "Conversations",
  "Repeats",
  "Latest size (chars)",
  "Chars per conversation",
  "Total characters",
];

const number = (value: number | null) => (value === null ? "Unknown" : value.toLocaleString());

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
    detail?: ReturnType<typeof example<M>> | null,
    display = "@min-[17rem]:@max-[52rem]:grid @min-[17rem]:@max-[52rem]:row-span-3 grid-rows-subgrid",
  ) =>
    h.div
      .class("flex flex-col min-w-0 wrap-anywhere @min-[52rem]:items-end " + display)
      .children(
        h.span.class("text-xs text-ink-muted @min-[52rem]:sr-only").children(label),
        h.div
          .class(
            "inline-flex min-h-7 items-center font-medium @min-[17rem]:@max-[52rem]:items-start @min-[17rem]:@max-[52rem]:[&>a]:items-start @min-[17rem]:@max-[36rem]/page:[&_button]:flex",
          )
          .children(value),
        detail && h.div.class("text-xs text-ink-muted").children(detail),
      );

  function skillSources({ skill, sources }: SkillInsight) {
    const labels = sources.map(({ agent, machine, loads }) => [
      agentName(agent),
      manyMachines && " · ",
      manyMachines &&
        MachineLabel(h, {
          key: `${skill}-${agent}-${machine}`,
          id: machine,
          name: groupName("machine", machine, names),
          machines: names.fleet?.machines ?? [],
        }),
      sources.length > 1 && " · " + plural(loads, "load"),
    ]);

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
        ? {
            key: skill,
            text: `${latest > first ? "↑" : "↓"} ${number(Math.abs(latest - first))} from first`,
            hint: `${number(first)} characters on first load`,
          }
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
        "grid grid-cols-3 @max-[17rem]:grid-cols-1 gap-x-3 @max-[17rem]:gap-y-2 px-4 py-3 @min-[52rem]:grid-cols-subgrid @min-[52rem]:col-span-full @min-[52rem]:items-center @min-[52rem]:gap-x-5 " +
          rowHighlight,
      )
      .children(
        h.div
          .class(
            "col-span-full min-w-0 wrap-anywhere @min-[17rem]:@max-[52rem]:mb-2 @min-[52rem]:col-span-1",
          )
          .children(
            h.h3.class("font-medium").children(skill),
            skillSources(item),
            additions > 0 &&
              h.p
                .class("mt-1 text-xs text-ink-muted")
                .children(
                  "Added again by Claude " +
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
                "self-center text-sm text-ink-muted @min-[17rem]:col-span-2 @min-[17rem]:@max-[52rem]:row-span-3 @min-[52rem]:col-span-3 @min-[52rem]:text-right",
              )
              .children("Text size unknown")
          : [
              metric(
                "Latest size (chars)",
                latest === null && minimum !== null
                  ? "At least " + number(minimum)
                  : compared(h, number(latest), change),
                difference(h, change),
              ),
              metric("Chars per conversation", number(average), null, "@max-[52rem]:hidden"),
              metric(
                "Total characters",
                measured < loads ? "At least " + number(characters) : number(characters),
                measured < loads ? `${number(measured)} of ${number(loads)} measured` : null,
              ),
            ],
        repeats > 0 &&
          h.div
            .class(
              "col-span-full flex flex-wrap items-center gap-x-2 @min-[17rem]:mt-2 text-[0.8125rem] text-ink-muted @min-[52rem]:hidden",
            )
            .children(
              example(h, plural(repeats, "repeat"), item.example, `Open a repeat load of ${skill}`),
              detail,
            ),
      );
  }

  return ComparisonTable(h, {
    title: "Skills",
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
  });
}
