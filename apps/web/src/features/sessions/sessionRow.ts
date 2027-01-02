import { DateTime, Redacted } from "effect";
import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { dateAndTime, timeOfDay } from "#/ui/dateFormats.ts";
import { formatMinutes } from "#/ui/formatDuration.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { shownColumns } from "../overview/columnOrder.ts";
import {
  detailNote,
  overviewCell,
  OverviewLink,
  type OverviewColumn,
  type RowMenu,
} from "../overview/OverviewTable.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { numbered } from "./eventPlace.ts";
import { hasMatch, highlighted, nearMatch } from "./highlighted.ts";
import { otherProviders, providerMarks } from "./otherProviders.ts";
import { shortDate } from "./sessionDates.ts";
import { isSearchable, lengthOf } from "./sessionQueries.ts";
import {
  dayOf,
  instant,
  machineName,
  projectOf,
  sessionTitle,
  starterText,
} from "./sessionsView.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { MachineIcons } from "#/rpc/Hub.ts";
import type { ListedSession, ProjectId } from "@fleetfrog/protocol/domain/history";
import type { SessionColumn, SessionsView } from "@fleetfrog/protocol/domain/preferences";

import type { Day, SearchText } from "./sessionQueries.ts";
import type { SessionPlaces } from "./sessionsView.ts";

export const sessionTableColumns = [
  { column: "project", label: "Project", minimumRem: 5 },
  { column: "machine", label: "Machine", minimumRem: 5 },
  { column: "agent", label: "Provider", minimumRem: 9 },
  { column: "prompts", label: "Prompts", minimumRem: 3.5 },
  { column: "active", label: "Last active", minimumRem: 6.5 },
  { column: "started", label: "Started", minimumRem: 5 },
  { column: "duration", label: "Duration", minimumRem: 5.5 },
  { column: "working", label: "Working time", minimumRem: 6 },
] as const satisfies ReadonlyArray<OverviewColumn<SessionColumn> & { readonly minimumRem: number }>;

export const sessionNameWidth = "@machines:min-w-53 @machines:grow @machines:basis-120 ";

export const sessionColumnWidths = {
  project: "@machines:basis-40 ",
  machine: "@machines:basis-40 ",
  agent: "@machines:basis-36 @min-[68rem]:basis-44 @machines:shrink-0 ",
  prompts: "@machines:basis-14 @machines:shrink-0 ",
  active: "@machines:basis-26 @min-[68rem]:basis-30 @machines:shrink-0 ",
  started: "@machines:basis-20 @machines:shrink-0 ",
  duration: "@machines:basis-22 @min-[68rem]:basis-27 @machines:shrink-0 ",
  working: "@machines:basis-24 @min-[68rem]:basis-27 @machines:shrink-0 ",
} satisfies Record<SessionColumn, string>;

export function incompleteNote<M>(h: Html.H<M>, session: { readonly endedShort: boolean }) {
  return session.endedShort
    ? h.span.class("text-ink-muted").children("Ended short")
    : h.span
        .class("inline-flex items-center gap-1 text-changes")
        .children(Icon(h, TriangleAlert, "size-3.5"), "Incomplete");
}

const nestingSteps = [
  { row: "ps-7 max-xs:ps-0", toggle: "start-0" },
  { row: "ps-10 max-xs:ps-2 @machines:ps-12", toggle: "start-3 max-xs:start-2 @machines:start-5" },
  { row: "ps-13 max-xs:ps-4 @machines:ps-17", toggle: "start-6 max-xs:start-4 @machines:start-10" },
  { row: "ps-16 max-xs:ps-6 @machines:ps-22", toggle: "start-9 max-xs:start-6 @machines:start-15" },
  {
    row: "ps-19 max-xs:ps-8 @machines:ps-27",
    toggle: "start-12 max-xs:start-8 @machines:start-20",
  },
] as const;

const deepestStep = {
  row: "ps-22 max-xs:ps-10 @machines:ps-32",
  toggle: "start-15 max-xs:start-10 @machines:start-25",
} as const;

export function nestingAt(depth: number) {
  return nestingSteps[depth] ?? deepestStep;
}

export const startedCount = (sessions: number) => `+${plural(sessions, "session")}`;

export function placeOf(
  { match, edit, numbering }: Pick<ListedSession, "match" | "edit" | "numbering">,
  text: typeof SearchText.Type,
) {
  if (match !== undefined) {
    return {
      at: match.ordinal,
      ...numbered(numbering),
      offset: match.offset,
      length: match.word ? Array.from(match.word).length : lengthOf(text),
    };
  }

  const at = edit?.ordinal ?? null;

  return at === null ? {} : { at, ...numbered(numbering) };
}

const incompleteId = (session: string) => `incomplete-${session}`;
const excerptId = (session: string) => `match-${session}`;
const starterId = (session: string) => `starter-${session}`;
const providersId = (session: string) => `providers-${session}`;
const copyId = (session: string) => `copy-${session}`;

function excerpt<M>(
  h: Html.H<M>,
  session: string,
  { snippet, word }: NonNullable<ListedSession["match"]>,
  text: typeof SearchText.Type,
) {
  const phrase = Redacted.value(text).trim();
  const wanted = word ? phrase.split(/\s+/u) : phrase;

  return h.span
    .attrs({ id: excerptId(session), dir: "auto" })
    .class("block truncate text-[0.8125rem] leading-snug text-ink-muted max-xs:line-clamp-4")
    .children(highlighted(h, nearMatch(snippet, wanted), wanted));
}

function describeOrigin<M>(h: Html.H<M>, { session, startedBy, latest }: ListedSession) {
  return [
    startedBy !== null &&
      h.span
        .key("starter")
        .attrs({ id: starterId(session), dir: "auto" })
        .children(starterText(startedBy)),
    latest !== null &&
      h.span.key("copy").attr("id", copyId(session)).children("Only in an earlier copy"),
  ].filter((note) => note !== false);
}

function noteLine<M>(h: Html.H<M>, notes: ReadonlyArray<View.Content<M>>) {
  return (
    notes.length > 0 &&
    h.span
      .key("notes")
      .class(detailNote(false))
      .children(notes.flatMap((note, index) => (index === 0 ? [note] : [" · ", note])))
  );
}

function summary<M>(h: Html.H<M>, item: ListedSession, compact: boolean) {
  const { reply, folder, incomplete, edit } = item;
  const said = edit === undefined ? reply?.trim() || null : null;
  const text = said ?? edit?.path ?? folder;

  const notes = [
    ...describeOrigin(h, item),
    !compact && incomplete && incompleteNote(h, item).key("incomplete"),
    !compact &&
      text !== null &&
      h.span
        .key("summary")
        .attr("dir", said === null ? "ltr" : "auto")
        .children(text),
  ].filter((note) => note !== false);

  return noteLine(h, notes);
}

function identity<M>(
  h: Html.H<M>,
  item: ListedSession,
  options: {
    readonly text: typeof SearchText.Type;
    readonly compact: boolean;
    readonly depth: number;
    readonly marksProviders: boolean;
    readonly warn: boolean;
  },
) {
  const { text, compact, depth, marksProviders } = options;
  const { session, match, started } = item;
  const title = sessionTitle(item);
  const phrase = Redacted.value(text).trim();

  const wanted =
    (match === undefined || match.word) && !hasMatch(title, phrase) ? phrase.split(/\s+/u) : phrase;

  const nested = depth > 0;

  const size = nested
    ? "truncate font-medium"
    : compact
      ? "md:truncate text-[0.9375rem] font-semibold max-md:line-clamp-2 max-md:wrap-anywhere max-xs:line-clamp-4"
      : "line-clamp-2 text-base font-semibold max-xs:line-clamp-4 @machines:block @machines:truncate";

  const oneLine = nested || (compact && match === undefined);

  const described = h.span.class("min-w-0 flex-1").children(
    h.span
      .class("flex items-baseline gap-x-2 " + (nested ? "" : "flex-wrap @machines:flex-nowrap"))
      .children(
        h.span
          .attr("dir", "auto")
          .class(
            "min-w-0 leading-snug text-ink max-xs:wrap-break-word group-hover:text-accent-text " +
              size,
          )
          .children(isSearchable(text) ? highlighted(h, title, wanted) : title),
        match === undefined &&
          started > 0 &&
          h.span
            .class(
              "shrink-0 text-[0.8125rem] text-ink-muted tabular-nums " +
                (nested ? "@max-machines:hidden" : ""),
            )
            .children(
              `+${started.toLocaleString()}`,
              h.span
                .class("@machines:@max-[68rem]:sr-only")
                .children(started === 1 ? " session" : " sessions"),
            ),
      ),
    options.warn && incompleteNote(h, item).attr("id", incompleteId(session)),
    match === undefined
      ? !nested && summary(h, item, compact)
      : [noteLine(h, describeOrigin(h, item)), excerpt(h, session, match, text).key("match")],
  );

  return h.span
    .class(overviewCell + sessionNameWidth + "col-span-6")
    .children(
      h.span
        .class(
          "flex gap-1.5 max-xs:block " +
            (oneLine ? "items-center max-md:items-start " : "items-start ") +
            nestingAt(depth).row,
        )
        .children(
          marksProviders && providerMarks(h, item, { id: providersId(session) }),
          described,
        ),
    );
}

export const sessionHref = (
  item: ListedSession,
  text: typeof SearchText.Type,
  project: typeof ProjectId.Type | null,
) =>
  AppRoute.Session.href({
    params: { session: item.session },
    search: { ...placeOf(item, text), ...openedFrom(project) },
  });

export function sessionLink<M>(
  h: Html.H<M>,
  item: ListedSession,
  options: {
    readonly places: SessionPlaces;
    readonly icons: typeof MachineIcons.success.Type;
    readonly text: typeof SearchText.Type;
    readonly view: SessionsView;
    readonly phone: boolean;
    readonly depth: number;
    readonly date: string | null;
    readonly zone: Day["zone"];
    readonly project: typeof ProjectId.Type | null;
    readonly menu: RowMenu<M>;
  },
) {
  const { places, icons, text, view, depth, date, zone, project, menu } = options;
  const { compact, hiddenColumns } = view;
  const { session, match, startedBy, latest } = item;
  const nested = depth > 0;
  const marksProviders = hiddenColumns.includes("agent");
  const started = instant(item.startedAt);
  const startedOn = dayOf(item.startedAt, zone);
  const active = instant(item.activeAt);
  const cellClass = "min-w-0 truncate ";

  const cells = {
    project: () =>
      h.span
        .key("project")
        .class(cellClass + sessionColumnWidths.project)
        .children(ProjectLabel(h, item.session, projectOf(places, item.project))),
    machine: () =>
      h.span
        .key("machine")
        .class(cellClass + sessionColumnWidths.machine + "text-ink-muted")
        .children(
          MachineLabel(h, {
            layout: "cell",
            key: item.session,
            id: item.machine,
            name: [machineName(places, item.machine)],
            machines: icons,
          }),
        ),
    agent: () =>
      h.span
        .key("agent")
        .class(
          "flex min-w-0 items-center gap-x-1.5 gap-y-0.5 " +
            (nested ? "overflow-hidden " : "flex-wrap ") +
            sessionColumnWidths.agent +
            "text-ink-muted",
        )
        .children(
          AgentIcon(h, item.tool),
          h.span.class("truncate").children(agentNames[item.tool]),
          otherProviders(h, item),
        ),
    prompts: () =>
      h.span
        .key("prompts")
        .class(cellClass + sessionColumnWidths.prompts + "text-ink-muted tabular-nums")
        .children(
          item.prompts.toLocaleString(),
          h.span.class("@machines:sr-only").children(item.prompts === 1 ? " prompt" : " prompts"),
        ),
    active: () =>
      h.span
        .key("active")
        .class(cellClass + sessionColumnWidths.active + "text-ink-muted")
        .children(
          active === null
            ? h.span.class("sr-only").children("Last active time unknown")
            : [
                h.span.class("@machines:sr-only").children("Active "),
                RelativeTime(h, { key: item.session, props: { at: active } }),
              ],
        ),
    started: () =>
      h.span
        .key("started")
        .class(cellClass + sessionColumnWidths.started + "text-ink-muted tabular-nums")
        .children(
          started === null
            ? h.span.class("sr-only").children("Start time unknown")
            : h.time
                .attrs({
                  datetime: DateTime.formatIso(started),
                  title: dateAndTime.format(DateTime.toEpochMillis(started)),
                })
                .children(
                  h.span.class("@machines:sr-only").children("Started "),
                  startedOn === null || startedOn === date
                    ? timeOfDay.format(DateTime.toEpochMillis(started))
                    : shortDate(startedOn),
                ),
        ),
    duration: () =>
      h.span
        .key("duration")
        .class(cellClass + sessionColumnWidths.duration + "text-ink-muted tabular-nums")
        .children(
          started === null || active === null
            ? h.span.class("sr-only").children("Duration unknown")
            : [
                h.span.class("@machines:sr-only").children("Lasted "),
                formatMinutes(DateTime.toEpochMillis(active) - DateTime.toEpochMillis(started)),
              ],
        ),
    working: () =>
      h.span
        .key("working")
        .class(
          cellClass +
            (item.worked === 0 ? "@max-machines:sr-only " : "") +
            sessionColumnWidths.working +
            "text-ink-muted tabular-nums",
        )
        .children(
          item.worked === 0
            ? h.span.class("sr-only").children("Working time unknown")
            : [h.span.class("@machines:sr-only").children("Worked "), formatMinutes(item.worked)],
        ),
  } satisfies Record<SessionColumn, () => View.Content<M>>;

  const shown = shownColumns(sessionTableColumns, view);

  const warn = options.phone && item.incomplete && (compact || nested || match !== undefined);

  const describedBy = [
    ...(warn ? [incompleteId(session)] : []),
    ...(marksProviders ? [providersId(session)] : []),
    ...(startedBy !== null && !nested ? [starterId(session)] : []),
    ...(latest !== null && !nested ? [copyId(session)] : []),
    ...(match === undefined ? [] : [excerptId(session)]),
  ].join(" ");

  return OverviewLink(h, {
    id: session,
    href: sessionHref(item, text, project),
    menu,
    label: sessionTitle(item),
    ...(describedBy !== "" && { describedBy }),
    density: nested ? "nested" : compact ? "compact" : "regular",
    grid: "wideName",
    identity: identity(h, item, { text, compact, depth, marksProviders, warn }),
    cells:
      shown.length === 0
        ? []
        : [
            h.span
              .key("cells")
              .class(
                "contents max-md:mt-1 max-md:mb-1 @max-machines:col-span-6 @max-machines:flex @max-machines:flex-wrap @max-machines:gap-x-3 @max-machines:text-[0.8125rem] " +
                  nestingAt(depth).row,
              )
              .children(
                shown.map(({ column }) => cells[column]()),
                nested &&
                  item.started > 0 &&
                  h.span
                    .key("started-count")
                    .class(cellClass + "text-ink-muted tabular-nums @machines:hidden")
                    .children(startedCount(item.started)),
              ),
          ],
  });
}
