import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowDown, ArrowLeft, ArrowUp, ChevronDown, ChevronRight } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { backToList } from "#/ui/backToList.ts";
import { timeOfDay } from "#/ui/dateFormats.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { Count } from "@fleetfrog/protocol/domain/count";

import { toggled } from "../../overview/overviewMenus.ts";
import { revealCurrent } from "../../overview/OverviewSidebar.ts";
import { openedFrom } from "../../projects/openedFrom.ts";
import { senderName } from "../promptSender.ts";
import { dayName } from "../sessionDates.ts";
import { ReadOutline, ReadPromptTotals, Today } from "../sessionQueries.ts";
import { instant } from "../sessionsView.ts";
import { shownView, viewOf, wholeSession } from "../SessionViewSwitch.ts";
import { addSpending, describePromptTotal } from "../timeline/timelineLabels.ts";
import { isOwn, listPrompts, ownPrompts, promptDays } from "./promptDays.ts";
import { startedLinks } from "./startedLinks.ts";

import type { ListedPrompt } from "./promptDays.ts";

const SessionRoute = AppRoute.subset(["Session"]);

const Model = Schema.Struct({
  listed: Schema.Boolean,
  daysOpen: Schema.NullOr(Schema.Boolean),
  changed: Schema.Array(Schema.String),
  announced: Schema.String,
});
type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  Outlined: {},
  Moved: {},
  Chose: { at: Count },
  Stepped: { at: Count, announced: Schema.String },
  Toggled: { key: Schema.String },
  ToggledList: {},
});
type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({
  Opened: { at: Count, keepFocus: Schema.Boolean },
});

const whole = new Intl.NumberFormat();
const mostRowsOpen = 200;
const longRun = 3_600_000;

function numberWidth(largest: number) {
  if (largest < 100) {
    return "w-5";
  }

  return largest < 1000 ? "w-[3ch]" : largest < 10_000 ? "w-[5ch]" : "w-[6ch]";
}

const toolClass =
  "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-disabled:hover:text-ink-muted";

const disclosure =
  "flex w-full items-start rounded-md text-start text-xs leading-5 text-ink-muted tabular-nums hover:bg-ink/5 hover:text-ink";

const agentsKey = ([{ ordinal }]: readonly [ListedPrompt, ...ListedPrompt[]]) =>
  `agents-${ordinal}`;

const startedKey = ({ ordinal }: ListedPrompt) => `started-${ordinal}`;

type Days = ReturnType<typeof promptDays>;

const isWithin = (prompts: ReadonlyArray<ListedPrompt>, ordinal: number | null) =>
  prompts.some((prompt) => prompt.ordinal === ordinal);

const opensDays = (days: Days) =>
  days.reduce((sum, { rows }) => sum + rows.length, 0) <= mostRowsOpen;

function isOpen({ changed }: Pick<Model, "changed">, key: string, byDefault: boolean) {
  return changed.includes(key) !== byDefault;
}

function reveal(model: Model, days: Days, current: number | null): Model {
  const daysOpen = model.daysOpen ?? opensDays(days);
  const day = days.find(({ prompts }) => isWithin(prompts, current));

  if (day === undefined) {
    return { ...model, daysOpen };
  }

  const run = day.rows.find((row) => row.kind === "agents" && isWithin(row.prompts, current));

  const holding = [
    ...(isOpen(model, day.key, daysOpen) ? [] : [day.key]),
    ...(run?.kind !== "agents" || isOpen(model, agentsKey(run.prompts), false)
      ? []
      : [agentsKey(run.prompts)]),
  ];

  return {
    ...model,
    daysOpen,
    changed: holding.reduce<ReadonlyArray<string>>(
      (changed, key) => toggled(changed, key, !changed.includes(key)),
      model.changed,
    ),
  };
}

function timeRange(prompts: ReadonlyArray<ListedPrompt>) {
  const times = prompts.flatMap(({ at }) => instant(at)?.epochMilliseconds ?? []);
  const [from] = times;
  const until = times.at(-1);

  return from === undefined || until === undefined || until < from
    ? null
    : { from, until, label: timeOfDay.formatRange(from, until) };
}

export const PromptsSidebar = Html.component({
  name: "PromptsSidebar",
  props: Schema.Struct({
    owner: Schema.String,
    purges: Count,
    route: SessionRoute,
    current: Schema.NullOr(Count),
    back: Schema.Struct({ href: Schema.String, label: Schema.String }),
  }),
  model: Model,
  message: Message,
  events: Events,
  queries: {
    day: { query: Today, args: () => ({}) },
    outline: {
      query: ReadOutline,
      args: ({ props: { owner, purges, route } }) => ({
        owner,
        purges,
        session: route.params.session,
      }),
      onChange: () => Message.Outlined(),
    },
    totals: {
      query: ReadPromptTotals,
      args: ({ props: { owner, purges, route } }) =>
        viewOf(route) === "conversation"
          ? undefined
          : { owner, purges, session: route.params.session },
    },
  },
})
  .make({
    init: () => ({ listed: false, daysOpen: null, changed: [], announced: "" }),
    onPropsChange: ({ current }, previous) =>
      current === previous.current ? undefined : Message.Moved(),
    update: ($, message) => {
      const { queries, props, model } = $;
      const outline = loadedValue(queries.outline);

      const revealed = () =>
        outline === null
          ? model
          : reveal(
              model,
              promptDays(
                listPrompts(outline, loadedValue(queries.totals)),
                loadedValue(queries.day)?.zone ?? null,
              ),
              props.current,
            );

      return Message.match(message, {
        Outlined: () => (model.daysOpen === null ? $.set(revealed()) : model),
        Moved: () => $.set({ ...revealed(), listed: false }),
        Chose: ({ at }) =>
          $.evolve({ listed: false, announced: "" }).emit(Events.Opened({ at, keepFocus: false })),
        Stepped: ({ at, announced }) =>
          $.evolve({ announced }).emit(Events.Opened({ at, keepFocus: true })),
        Toggled: ({ key }) =>
          $.evolve({ changed: toggled(model.changed, key, !model.changed.includes(key)) }),
        ToggledList: () => $.evolve({ listed: !model.listed }),
      });
    },
    view: (h, model) => {
      const { route, current, back } = h.props;
      const { listed, announced } = model;
      const outline = loadedValue(h.queries.outline);
      const day = loadedValue(h.queries.day);
      const totals = loadedValue(h.queries.totals);
      const shown = shownView(route, outline?.session.started ?? 0);
      const timed = shown !== "conversation";
      const within = openedFrom(route.search.project);
      const prompts = outline === null ? [] : listPrompts(outline, totals);
      const days = promptDays(prompts, day?.zone ?? null);
      const daysOpen = model.daysOpen ?? opensDays(days);
      const total = new Map(totals?.map((prompt) => [prompt.ordinal, prompt]));
      const own = ownPrompts(prompts);
      const width = numberWidth(outline?.prompts.length ?? 0);
      const indent = "shrink-0 " + width;

      const totalLine = (sent: ReadonlyArray<ListedPrompt>) => {
        const sum = addSpending(sent.flatMap(({ ordinal }) => total.get(ordinal) ?? []));

        return (
          timed &&
          h.span
            .class("block min-h-4 text-xs leading-4 font-normal text-ink-muted tabular-nums")
            .children(sum && describePromptTotal(sum))
        );
      };

      const toggle = (key: string, open: boolean) =>
        h.button
          .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
          .on("click", Message.Toggled({ key }));

      const chevron = (open: boolean) =>
        Icon(h, ChevronRight, "size-3 shrink-0 " + (open ? "rotate-90" : "rtl:-scale-x-100"));

      const startedBy = (prompt: ListedPrompt) => {
        const { started, number } = prompt;
        const key = startedKey(prompt);
        const open = isOpen(model, key, false);

        return (
          started.length > 0 && [
            toggle(key, open)
              .key("started")
              .class(disclosure + " min-h-7 gap-2.5 px-2.5 py-1")
              .children(
                h.span.class(indent + " flex h-5 items-center justify-end").children(chevron(open)),
                h.span.children(
                  plural(started.length, "session"),
                  h.span
                    .class("sr-only")
                    .children(` started by prompt ${number === null ? "" : whole.format(number)}`),
                ),
              ),
            open &&
              h.div
                .key("sessions")
                .class("flex gap-2.5 ps-2.5")
                .children(
                  h.span.class(indent + " text-xs"),
                  h.ul.class("-ms-2 min-w-0 flex-1 text-[0.8125rem]").children(
                    startedLinks(h, started, {
                      search: { ...within, ...(timed && { view: "timeline" as const }) },
                    }),
                  ),
                ),
          ]
        );
      };

      const promptRow = (prompt: ListedPrompt) => {
        const { ordinal, number, fromAgent, text } = prompt;
        const isCurrent = ordinal === current;

        return h.li.key(String(ordinal)).children(
          h.button
            .key("prompt")
            .attrs({ type: "button", "aria-current": isCurrent ? "true" : undefined })
            .on("click", Message.Chose({ at: ordinal }))
            .class(sidebarList.row(isCurrent) + " flex gap-2.5 py-2")
            .children(
              h.span
                .class(
                  indent +
                    " text-end text-xs leading-5 whitespace-nowrap text-ink-muted tabular-nums",
                )
                .children(number === null ? "" : whole.format(number)),
              h.span.class("min-w-0 flex-1").children(
                number !== null &&
                  !isOwn(prompt) &&
                  outline !== null &&
                  h.span.class("sr-only").children(`${senderName(prompt, outline.session.tool)}: `),
                h.span
                  .attr("dir", "auto")
                  .class("line-clamp-2" + (fromAgent ? " text-ink-muted" : ""))
                  .children(text.trim()),
                " ",
                totalLine([prompt]),
              ),
            ),
          startedBy(prompt),
        );
      };

      const agentsRow = (sent: readonly [ListedPrompt, ...ListedPrompt[]]) => {
        const key = agentsKey(sent);
        const open = isOpen(model, key, false);
        const holdsCurrent = !open && isWithin(sent, current);
        const range = timeRange(sent);
        const started = sent.reduce((sum, prompt) => sum + prompt.started.length, 0);
        const lasted = range !== null && range.until - range.from >= longRun;

        return h.li.key(key).children(
          toggle(key, open)
            .key("agents")
            .attr("aria-current", holdsCurrent ? "true" : undefined)
            .class(
              holdsCurrent
                ? sidebarList.row(true) +
                    " flex min-h-8 items-start gap-2.5 py-1.5 text-xs leading-5"
                : disclosure + " min-h-8 gap-2.5 px-2.5 py-1.5",
            )
            .children(
              h.span.class(indent + " flex h-5 items-center justify-end").children(chevron(open)),
              h.span
                .class("min-w-0 flex-1")
                .children(
                  `${whole.format(sent.length)} from agents`,
                  started > 0 && ` · ${plural(started, "session")}`,
                  lasted && h.span.class("block leading-4").children(range.label),
                  totalLine(sent),
                ),
            ),
          open && h.ol.key("prompts").class(sidebarList.rows).children(sent.map(promptRow)),
        );
      };

      const rowsOf = ({ rows }: Days[number]) =>
        h.ol
          .key("rows")
          .class(sidebarList.rows)
          .children(
            rows.map((row) =>
              row.kind === "agents" ? agentsRow(row.prompts) : promptRow(row.prompt),
            ),
          );

      const daySection = (section: Days[number]) => {
        const { key, date, count, prompts: sent } = section;
        const open = isOpen(model, key, daysOpen);
        const range = timeRange(sent);

        return h.div
          .key(key)
          .class(sidebarList.ungrouped)
          .children(
            toggle(key, open)
              .key("day")
              .attr("aria-current", !open && isWithin(sent, current) ? "true" : undefined)
              .class(sidebarList.heading)
              .children(
                h.span
                  .class("min-w-0 flex-1")
                  .children(
                    h.span
                      .class("text-ink")
                      .children(
                        date === null || day === null ? "Time unknown" : dayName(date, day.today),
                      ),
                    range !== null &&
                      h.span.class("ps-2 font-normal tabular-nums").children(range.label),
                    totalLine(sent),
                  ),
                h.span
                  .class(sidebarList.headingCount)
                  .children(
                    whole.format(count),
                    h.span.class("sr-only").children(count === 1 ? " prompt" : " prompts"),
                  ),
                Icon(h, ChevronDown, "shrink-0 " + (open ? "" : "-rotate-90 rtl:rotate-90")),
              ),
            open && rowsOf(section),
          );
      };

      const step = (label: string, prompt: ListedPrompt | undefined, icon: typeof ArrowUp) => {
        const button = h.button
          .key(label)
          .attrs({
            type: "button",
            "aria-label": label,
            title: label,
            "aria-disabled": prompt === undefined ? "true" : undefined,
          })
          .class(toolClass)
          .children(Icon(h, icon, "size-4.5"));

        return prompt === undefined
          ? button
          : button.on(
              "click",
              Message.Stepped({
                at: prompt.ordinal,
                announced: `Prompt ${whole.format(prompt.number ?? 0)}: ${prompt.text.trim()}`,
              }),
            );
      };

      return h.nav.attr("aria-label", "Prompts").children(
        h.div.class(sidebarList.toolbar).children(
          h.a
            .attrs({ href: back.href, "aria-label": back.label, title: back.label })
            .class(toolClass)
            .onMount(backToList())
            .children(Icon(h, ArrowLeft, "size-4.5 rtl:-scale-x-100")),
          h.h2
            .class("min-w-0 flex-1 px-1 font-semibold max-xs:px-0 max-xs:wrap-normal")
            .children(
              "Prompts ",
              h.span
                .class("font-normal text-ink-muted tabular-nums")
                .children(whole.format(outline?.prompts.length ?? 0)),
            ),
          own.length > 0 && [
            step(
              "Your previous prompt",
              own.findLast(({ ordinal }) => current !== null && ordinal < current),
              ArrowUp,
            ),
            step(
              "Your next prompt",
              own.find(({ ordinal }) => current === null || ordinal > current),
              ArrowDown,
            ),
          ],
          h.button
            .key("list")
            .attrs({
              type: "button",
              "aria-label": "Prompt list",
              "aria-expanded": listed ? "true" : "false",
            })
            .on("click", Message.ToggledList())
            .class(toolClass + " md:hidden")
            .children(Icon(h, ChevronDown, "size-4.5 " + (listed ? "rotate-180" : ""))),
        ),
        h.p.key("announced").attr("role", "status").class("sr-only").children(announced),
        h.div
          .class(
            "relative max-h-[min(18rem,50dvh)] md:max-h-[calc(100dvh-var(--app-header-height)-3.25rem)] " +
              sidebarList.scroller +
              (listed ? "" : " max-md:hidden"),
          )
          .onMount(
            revealCurrent({
              current: String(current ?? ""),
              loaded: true,
              listed,
              searching: false,
              detailed: timed,
            }),
          )
          .children(
            timed &&
              outline !== null &&
              outline.session.started > 0 &&
              h.div
                .key("whole")
                .class(sidebarList.ungrouped)
                .children(
                  h.a
                    .attrs({
                      href: AppRoute.Session.href({
                        params: route.params,
                        search: wholeSession(route.search),
                      }),
                      "aria-current": shown === "sessions" ? "true" : undefined,
                    })
                    .class(sidebarList.row(shown === "sessions") + " block py-2")
                    .children(
                      "Whole session ",
                      h.span
                        .class("mt-0.5 block text-xs leading-4 text-ink-muted tabular-nums")
                        .children(plural(outline.session.started, "session")),
                    ),
                ),
            prompts.length === 0
              ? h.p.class("px-4 py-6 text-ink-muted").children("No prompts recorded.")
              : days.map((section) =>
                  days.length === 1
                    ? h.div.key("prompts").class(sidebarList.ungrouped).children(rowsOf(section))
                    : daySection(section),
                ),
          ),
      );
    },
  })
  .pipe(Component.provide([Today.layer, ReadOutline.layer, ReadPromptTotals.layer]));
