import { DateTime } from "effect";
import { Mount } from "effect/ui";
import { ChevronRight, Ellipsis, Eye, EyeOff } from "lucide";

import { dateAndTime, dayAndTime } from "#/ui/dateFormats.ts";
import { formatMinutes } from "#/ui/formatDuration.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { alertIcons, alertTones } from "./alertLevels.ts";
import { alertRowId, revealAlert } from "./revealAlert.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ActiveAlert, PastAlert } from "@fleetfrog/protocol/domain/alert";

const levelNames = { critical: "Critical", warning: "Warning" };

const columns =
  "grid gap-x-4 ps-4 pe-2 text-sm grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,1fr)_9rem_9rem_7rem_2.25rem]";

const cell = "text-ink-muted max-md:hidden";

interface Marking<M> {
  readonly marked: boolean;
  readonly onReveal: M | null;
}

interface Shown<M> extends Marking<M> {
  readonly muted: boolean;
  readonly linked: boolean;
}

export function alertSection<M, R>(
  h: Html.H<M>,
  title: string,
  headings: ReadonlyArray<string>,
  rows: View.Children<M, R>,
) {
  return h.section
    .key(title)
    .attr("aria-label", title)
    .children(
      h.div.class(`${columns} items-baseline bg-surface-raised py-2 text-ink-muted`).children(
        h.h2.class("font-medium").children(title),
        headings.map((heading) =>
          h.span
            .key(heading)
            .attr("aria-hidden", "true")
            .class("text-[0.8125rem] max-md:hidden")
            .children(heading),
        ),
      ),
      rows,
    );
}

function alertRow<M, R>(
  h: Html.H<M>,
  { id, level, title, detail, fixPath }: ActiveAlert | PastAlert,
  { marked, onReveal, muted, linked }: Shown<M>,
  summary: View.Children<M, R>,
  cells: View.Children<M, R>,
) {
  const name = `font-medium wrap-anywhere ${muted ? "text-ink-muted" : ""}`;

  return h.li
    .key(id)
    .attrs({
      id: alertRowId(id),
      tabindex: "-1",
      "aria-current": marked ? "true" : undefined,
    })
    .class(
      `${columns} relative scroll-mt-20 items-center border-t border-line py-3 focus-visible:-outline-offset-2 md:min-h-17 md:py-2 ${marked ? "bg-accent-soft" : ""} ${linked ? "group hover:bg-fill-hover" : ""}`,
    )
    .children(
      h.div.class("flex min-w-0 items-start gap-3").children(
        onReveal !== null &&
          h.span
            .key("mark")
            .class("absolute")
            .onMount(revealAlert().pipe(Mount.map(() => onReveal))),
        Icon(h, alertIcons[level], `mt-0.5 ${muted ? "text-ink-muted" : alertTones[level]}`),
        h.div.class("min-w-0").children(
          h.span.class("sr-only").children(`${levelNames[level]}: `),
          linked
            ? h.a
                .attr("href", fixPath)
                .class(`${name} group-hover:text-accent-text after:absolute after:inset-0`)
                .children(
                  title,
                  Icon(
                    h,
                    ChevronRight,
                    "ms-0.5 inline size-4 align-text-bottom text-ink-muted rtl:-scale-x-100",
                  ),
                )
            : h.span.class(name).children(title),
          h.span.class("block text-[0.8125rem] text-ink-muted wrap-anywhere").children(detail),
          h.span.class("block text-[0.8125rem] text-ink-muted md:hidden").children(summary),
        ),
      ),
      cells,
    );
}

const spoken = <M>(h: Html.H<M>, label: string) => h.span.class("sr-only").children(`${label} `);

export function activeAlertRow<M>(
  h: Html.H<M>,
  alert: ActiveAlert,
  options: Marking<M> & {
    readonly menuOpen: boolean;
    readonly onMenu: (open: boolean) => M;
    readonly onDismiss: (dismissed: boolean) => M;
  },
) {
  const { id, title, startedAt, dismissed } = alert;

  const started = (key: string) => [
    spoken(h, "Started"),
    RelativeTime(h, { key: `${id}-${key}`, props: { at: startedAt } }),
  ];

  return alertRow(
    h,
    alert,
    { ...options, muted: dismissed, linked: true },
    [...started("summary"), dismissed && " · Dismissed"],
    [
      h.span.class(cell).children(...started("started")),
      h.span.class(`${cell} md:col-span-2`).children(dismissed && "Dismissed"),
      Menu(h, {
        key: id,
        label: `Actions for ${title}`,
        open: options.menuOpen,
        onOpenChange: options.onMenu,
        trigger: [Icon(h, Ellipsis)],
        triggerClass:
          "relative z-1 grid size-9 place-items-center rounded-md text-ink-muted hover:bg-fill-hover hover:text-ink pointer-coarse:size-11",
        content: [
          MenuItem(
            h,
            dismissed ? Eye : EyeOff,
            dismissed ? "Restore" : "Dismiss",
            options.onDismiss(!dismissed),
          ),
        ],
      }),
    ],
  );
}

const endings = { cleared: null, removed: "Removed", turnedOff: "Turned off" };

function moment<M>(h: Html.H<M>, at: DateTime.Utc) {
  const date = DateTime.toDate(at);

  return h.time
    .attrs({ datetime: date.toISOString(), title: dateAndTime.format(date) })
    .children(dayAndTime.format(date));
}

export function pastAlertRow<M>(h: Html.H<M>, alert: PastAlert, marking: Marking<M>) {
  const { startedAt, endedAt, endedBecause } = alert;
  const lasted = formatMinutes(DateTime.toEpochMillis(endedAt) - DateTime.toEpochMillis(startedAt));
  const ending = endings[endedBecause];

  return alertRow(
    h,
    alert,
    { ...marking, muted: true, linked: endedBecause !== "removed" },
    [
      spoken(h, "Started"),
      moment(h, startedAt),
      " · ",
      ending === null && spoken(h, "Lasted"),
      ending ?? lasted,
    ],
    [
      h.span.class(cell).children(spoken(h, "Started"), moment(h, startedAt)),
      h.span
        .class(cell)
        .children(
          spoken(h, "Ended"),
          moment(h, endedAt),
          ending !== null && h.span.class("block text-[0.8125rem]").children(ending),
        ),
      h.span.class(cell).children(spoken(h, "Lasted"), lasted),
    ],
  );
}
