import { DateTime, Redacted } from "effect";
import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { Icon } from "#/ui/Icon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sessionColumns } from "@fleetfrog/protocol/domain/preferences";

import {
  detailNote,
  overviewCell,
  OverviewRow,
  type OverviewColumn,
} from "../overview/OverviewTable.ts";
import { highlighted, nearMatch } from "./highlighted.ts";
import { instant, machineName, projectOf, sessionTitle, startOf } from "./sessionsView.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ListedSession } from "@fleetfrog/protocol/domain/history";
import type { SessionColumn, SessionsView } from "@fleetfrog/protocol/domain/preferences";

import type { SearchText } from "./sessionQueries.ts";
import type { SessionPlaces, SessionProject } from "./sessionsView.ts";

export const sessionTableColumns = [
  { column: "project", label: "Project" },
  { column: "machine", label: "Machine" },
  { column: "agent", label: "Agent" },
  { column: "prompts", label: "Prompts" },
  { column: "active", label: "Last activity" },
  { column: "started", label: "Started" },
] as const satisfies ReadonlyArray<OverviewColumn<SessionColumn>>;

export const sessionNameWidth = "@machines:min-w-53 @machines:grow @machines:basis-120 ";

export const sessionColumnWidths = {
  project: "@machines:basis-40 ",
  machine: "@machines:basis-32 ",
  agent: "@machines:basis-24 @machines:shrink-0 ",
  prompts: "@machines:basis-14 @machines:shrink-0 ",
  active: "@machines:basis-30 @machines:shrink-0 ",
  started: "@machines:basis-20 @machines:shrink-0 ",
} satisfies Record<SessionColumn, string>;

const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function projectLabel<M>(h: Html.H<M>, { name, icon, group }: SessionProject) {
  return h.span
    .attr("data-color", group?.color ?? "none")
    .class("flex min-w-0 items-center gap-2")
    .children(
      h.span
        .class("group-mark")
        .children(PickedIcon(h, { icon, fallback: "project", className: "size-4" })),
      h.span.class("truncate").children(name),
    );
}

export function incompleteNote<M>(h: Html.H<M>) {
  return h.span
    .class("inline-flex items-center gap-1 text-changes")
    .children(Icon(h, TriangleAlert, "size-3.5"), "Incomplete");
}

const excerptId = (session: string) => `match-${session}`;

function detail<M>(
  h: Html.H<M>,
  { session, match, reply, folder, incomplete, parent }: ListedSession,
  { text: phrase, compact }: { readonly text: typeof SearchText.Type; readonly compact: boolean },
) {
  if (match !== undefined) {
    const wanted = Redacted.value(phrase).trim();

    return h.span
      .attrs({ id: excerptId(session), dir: "auto" })
      .class("block truncate text-[0.8125rem] leading-snug text-ink-muted")
      .children(
        parent !== null && "Subagent · ",
        highlighted(h, nearMatch(match.snippet, wanted), wanted),
      );
  }

  const summary = reply?.trim() || null;
  const text = summary ?? folder;

  return h.span
    .class(detailNote(compact))
    .children(
      incomplete && incompleteNote(h),
      incomplete && text !== null && " · ",
      text !== null && h.span.attr("dir", summary === null ? "ltr" : "auto").children(text),
    );
}

export function sessionRow<M>(
  h: Html.H<M>,
  item: ListedSession,
  options: {
    readonly places: SessionPlaces;
    readonly text: typeof SearchText.Type;
    readonly view: SessionsView;
  },
) {
  const { places, text, view } = options;
  const { compact, hiddenColumns } = view;
  const { session, match } = item;
  const started = startOf(item);
  const active = instant(item.activeAt);
  const name = sessionTitle(item);
  const cellClass = "min-w-0 truncate ";

  const cells = {
    project: () =>
      h.span
        .key("project")
        .class(cellClass + sessionColumnWidths.project)
        .children(projectLabel(h, projectOf(places, item.project))),
    machine: () =>
      h.span
        .key("machine")
        .class(cellClass + sessionColumnWidths.machine + "text-ink-muted")
        .children(machineName(places, item.machine)),
    agent: () =>
      h.span
        .key("agent")
        .class(cellClass + sessionColumnWidths.agent + "text-ink-muted")
        .children(agentNames[item.tool]),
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
            ? h.span.class("sr-only").children("Last activity unknown")
            : [
                h.span.class("@machines:sr-only").children("Active "),
                RelativeTime(h, { key: "active", props: { at: active } }),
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
                  title: full.format(DateTime.toEpochMillis(started)),
                })
                .children(time.format(DateTime.toEpochMillis(started))),
        ),
  } satisfies Record<SessionColumn, () => View.Content<M>>;

  const shown = sessionColumns.filter((column) => !hiddenColumns.includes(column));

  return OverviewRow(h, {
    id: session,
    href: AppRoute.Session.href({
      params: { session },
      search: match === undefined ? {} : { at: match.ordinal },
    }),
    label: name,
    ...(match !== undefined && { describedBy: excerptId(session) }),
    compact,
    grid: "wideName",
    identity: h.span.class(overviewCell + sessionNameWidth + "col-span-6").children(
      h.span
        .attr("dir", "auto")
        .class(
          "leading-snug font-semibold text-ink group-hover:text-accent-text " +
            (compact
              ? "line-clamp-1 text-[0.9375rem]"
              : "line-clamp-2 text-base @machines:line-clamp-1"),
        )
        .children(name),
      detail(h, item, { text, compact }),
    ),
    cells:
      shown.length === 0
        ? []
        : [
            h.span
              .key("cells")
              .class(
                "contents @max-machines:col-span-6 @max-machines:flex @max-machines:flex-wrap @max-machines:gap-x-3 @max-machines:text-[0.8125rem]",
              )
              .children(shown.map((column) => cells[column]())),
          ],
  });
}
