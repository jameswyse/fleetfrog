import { Effect, Redacted, Schema, Stream, Struct } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  Clock,
  Maximize2,
  Minimize2,
  Pause,
  Search,
  WrapText,
} from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { tabVisible } from "#/rpc/tabVisible.ts";
import { CopyButton } from "#/ui/CopyButton.ts";
import { Icon } from "#/ui/Icon.ts";
import {
  advanceLogCursor,
  type LogCursor,
  LogEntry,
  LogPage,
  logProblem,
  logProblems,
} from "@fleetfrog/protocol/domain/containerLogs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { toolClass } from "../overview/overviewMenus.ts";
import { viewCopy } from "../preferences/preferenceCopy.ts";

const settings = Schema.Struct({ wrap: Schema.Boolean, times: Schema.Boolean });
const preferences = viewCopy("fleetfrog.containerLogs", settings, { wrap: true, times: true });

const save = Command.make("ContainerLogs/save", { args: settings.fields }, (value) =>
  Effect.sync(() => {
    preferences.save(value);

    return Component.noop;
  }),
);

const Message = UiSchema.TaggedEnum({
  Received: { page: LogPage, earlier: Schema.Boolean },
  Paused: {},
  Latest: {},
  Earlier: {},
  Searched: { query: Schema.String },
  Moved: { back: Schema.Boolean },
  Changed: settings.fields,
});

const stream = Mount.makeStream(
  "ContainerLogs",
  {
    args: {
      machine: MachineId,
      container: Schema.String,
      active: Schema.Boolean,
      until: Schema.NullOr(Schema.String),
      attempt: Schema.Int,
    },
  },
  (node: HTMLElement, _, changes) =>
    Stream.unwrap(
      Effect.map(Hub, (hub) => {
        node.focus({ preventScroll: true });
        let cursor: LogCursor = {};

        return changes.pipe(
          Stream.changesWith(
            (a, b) =>
              a.active === b.active &&
              a.until === b.until &&
              a.attempt === b.attempt &&
              a.container === b.container &&
              a.machine === b.machine,
          ),
          Stream.switchMap(({ active, machine, container, until }) =>
            !active
              ? Stream.empty
              : tabVisible.pipe(
                  Stream.changes,
                  Stream.switchMap((visible) =>
                    !visible
                      ? Stream.empty
                      : hub
                          .watch((client) =>
                            client.WatchContainerLogs({
                              machine,
                              container,
                              ...(until ? { until } : cursor),
                            }),
                          )
                          .pipe(
                            Stream.map((result) => {
                              const page =
                                result._tag === "Ready" ? result.value : logProblem("Timeout");

                              if (page.problem === "Denied") {
                                cursor = {};
                              } else if (!until) {
                                cursor = advanceLogCursor(cursor, Redacted.value(page.entries));
                              }

                              return Message.Received({ page, earlier: Boolean(until) });
                            }),
                          ),
                  ),
                ),
          ),
        );
      }),
    ),
);

const position = Mount.makeStream(
  "LogPosition",
  {
    args: {
      loading: Schema.Boolean,
      follow: Schema.Boolean,
      revision: Schema.Int,
      match: Schema.Int,
      query: Schema.String,
    },
  },
  (node: HTMLElement, _, changes) => {
    let previousHeight = 0;

    return changes.pipe(
      Stream.changesWith(
        (a, b) =>
          a.loading === b.loading &&
          a.follow === b.follow &&
          a.revision === b.revision &&
          a.match === b.match &&
          a.query === b.query,
      ),
      Stream.switchMap(({ follow, query, loading }) =>
        Stream.suspend(() => {
          if (loading) {
            previousHeight = node.scrollHeight;
          } else if (follow) {
            node.scrollTop = node.scrollHeight;
            previousHeight = 0;
          } else if (previousHeight) {
            node.scrollTop += node.scrollHeight - previousHeight;
            previousHeight = 0;
            node.focus({ preventScroll: true });
          } else if (query) {
            node.querySelector("mark")?.scrollIntoView({ block: "nearest", inline: "nearest" });
          }

          return follow
            ? Stream.fromEventListener(node, "scroll").pipe(
                Stream.filter(() => node.scrollTop + node.clientHeight < node.scrollHeight - 3),
                Stream.map(() => Message.Paused()),
              )
            : Stream.empty;
        }),
      ),
    );
  },
);

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const date = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});

const maxLines = 1500;

const DisplayLine = Schema.Struct({
  ...LogEntry.fields,
  shortened: Schema.optionalKey(Schema.Literal(true)),
});

function latestLines(entries: readonly (typeof DisplayLine.Type)[]) {
  let left = 1024 * 1024;
  let start = entries.length;

  while (start > 0 && entries.length - start < maxLines) {
    left -= (entries[start - 1]?.text.length ?? 0) + 48;

    if (left < 0) {
      break;
    }

    start--;
  }

  return entries.slice(start);
}

export function findLogMatch(lines: readonly LogEntry[], query: string, index: number) {
  const term = query.toLowerCase();
  let count = 0;
  let row = -1;
  let start = -1;

  if (term) {
    for (const [i, line] of lines.entries()) {
      const text = line.text.toLowerCase();

      for (
        let offset = text.indexOf(term);
        offset >= 0;
        offset = text.indexOf(term, offset + term.length)
      ) {
        if (count === index) {
          row = i;
          start = offset;
        }

        count++;
      }
    }
  }

  return { count, row, start };
}

export const ContainerLogs = Html.component({
  name: "ContainerLogs",
  props: Schema.Struct({
    machine: MachineId,
    container: Schema.String,
    name: Schema.String,
    full: Schema.Boolean,
    expand: Schema.String,
    details: Schema.String,
    available: Schema.Boolean,
    online: Schema.Boolean,
    replacements: Schema.Array(Schema.Struct({ name: Schema.String, href: Schema.String })),
  }),
  model: Schema.Struct({
    name: Schema.String,
    ...settings.fields,
    entries: Schema.Redacted(Schema.Array(DisplayLine)),
    paused: Schema.Boolean,
    running: Schema.Boolean,
    loaded: Schema.Boolean,
    more: Schema.Boolean,
    noEarlier: Schema.Boolean,
    until: Schema.NullOr(Schema.String),
    problem: LogPage.fields.problem,
    query: Schema.String,
    match: Schema.Int,
    revision: Schema.Int,
    attempt: Schema.Int,
  }),
  message: Message,
}).make({
  init: ({ props }) => ({
    name: props.name,
    ...preferences.load(),
    entries: Redacted.make<readonly LogEntry[]>([]),
    paused: false,
    running: true,
    loaded: false,
    more: false,
    noEarlier: false,
    until: null,
    problem: null,
    query: "",
    match: 0,
    revision: 0,
    attempt: 0,
  }),
  update: {
    Received: ($, { page, earlier }) => {
      const model = $.model;

      if (earlier !== Boolean(model.until) || (!earlier && model.paused)) {
        return $;
      }

      if (page.problem === "Interrupted") {
        return $.evolve({ problem: page.problem });
      }

      if (page.problem === "Denied") {
        return $.evolve({
          entries: Redacted.make([]),
          query: "",
          match: 0,
          more: false,
          noEarlier: false,
          loaded: false,
          problem: page.problem,
          until: null,
          paused: true,
        });
      }

      if (page.problem) {
        return $.evolve({ problem: page.problem, until: null, paused: true });
      }

      const entries = Redacted.value(page.entries);

      const lines =
        page.limited && entries[0]
          ? [{ ...entries[0], shortened: true as const }, ...entries.slice(1)]
          : entries;

      const existing = Redacted.value(model.entries);

      if (!lines.length && model.loaded && !earlier) {
        return page.running === model.running && !model.problem
          ? $
          : $.evolve({ running: page.running, problem: null });
      }

      const all = earlier ? [...lines, ...existing] : [...existing, ...lines];

      if (earlier && lines.length && existing[0]?.shortened) {
        all[lines.length] = Struct.omit(existing[0], ["shortened"]);
      }

      const next = latestLines(all);

      return $.evolve({
        loaded: true,
        entries: Redacted.make(next),
        problem: null,
        running: page.running,
        until: null,
        revision: model.revision + 1,
        match: 0,
        noEarlier: earlier && lines.length === 0,
        more:
          lines.length > 0 &&
          next.length === all.length &&
          next.length < maxLines &&
          (earlier || !existing.length ? lines.length === 500 || page.limited : model.more),
      });
    },
    Paused: ($) => $.evolve({ paused: true }),
    Latest: ($) =>
      $.evolve({
        query: "",
        match: 0,
        paused: false,
        until: null,
        problem: null,
        running: true,
        attempt: $.model.attempt + 1,
      }),
    Earlier: ($) =>
      $.evolve({
        paused: true,
        until: Redacted.value($.model.entries)[0]?.at ?? null,
        problem: null,
      }),
    Searched: ($, { query }) => $.evolve({ query, match: 0, paused: true }),
    Moved: ($, { back }) => {
      const { query, entries, match } = $.model;
      const { count } = findLogMatch(Redacted.value(entries), query, match);

      return count ? $.evolve({ match: (match + (back ? -1 : 1) + count) % count }) : $;
    },
    Changed: ($, { wrap, times }) => $.evolve({ wrap, times }).run(save.make({ wrap, times })),
  },
  view: (h, m) => {
    const { machine, container, details, expand, full, available, online, replacements } = h.props;

    const { paused, running, loaded, until, wrap, times, query, match, attempt, revision } = m;

    const problem = paused && !until && m.problem === "Interrupted" ? null : m.problem;
    const entries = Redacted.value(m.entries);
    const { count, row, start } = findLogMatch(entries, query, match);

    const active =
      online && available && (!problem || problem === "Interrupted") && (Boolean(until) || !paused);

    const nav = "inline-flex min-h-10 items-center gap-1.5 text-accent-text hover:underline";
    const button = toolClass(false) + " !px-2 justify-center";
    const selected = (pressed: boolean) => toolClass(pressed) + " !px-2 justify-center";
    const missing = problem === "Missing" || !available;
    const replacement = missing ? replacements.find((r) => r.name === m.name) : undefined;

    const toggle = (
      label: string,
      icon: typeof Clock,
      pressed: boolean,
      message: typeof Message.Type,
    ) =>
      h.button
        .class(selected(pressed))
        .attrs({
          type: "button",
          title: label,
          "aria-label": label,
          "aria-pressed": pressed ? "true" : "false",
        })
        .on("click", message)
        .children(Icon(h, icon));

    const move = (back: boolean) =>
      h.button
        .class(button)
        .attrs({
          type: "button",
          "aria-label": back ? "Previous match" : "Next match",
        })
        .disabled(!count)
        .on("click", Message.Moved({ back }))
        .children(Icon(h, back ? ChevronUp : ChevronDown));

    const playback = !running ? "Stopped" : paused ? "Paused" : "Live";
    const status = online ? playback : "Offline";
    let lastDay = "";

    return h.section
      .class("flex min-h-0 flex-1 flex-col gap-2")
      .attrs({ "aria-label": "Container logs", tabindex: "-1" })
      .onMount(stream({ machine, container, active, until, attempt }))
      .children(
        h.div.class("flex items-center gap-5 border-b border-line").children(
          h.a.class("py-2 hover:underline").attr("href", details).children("Details"),
          h.span
            .class("border-b-2 border-accent py-2 font-semibold text-accent-text")
            .attr("aria-current", "page")
            .children("Logs"),
          h.div.class("ms-auto flex items-center gap-3").children(
            loaded &&
              online &&
              running &&
              !paused &&
              available &&
              h.button
                .class("inline-flex min-h-10 items-center gap-1")
                .attr("type", "button")
                .on("click", Message.Paused())
                .children(Icon(h, Pause), "Pause"),
            h.a
              .class(nav)
              .attrs({
                href: expand,
                title: full ? "Show in panel" : "Full width",
                "aria-label": full ? "Show in panel" : "Full width",
              })
              .children(Icon(h, full ? Minimize2 : Maximize2)),
          ),
        ),
        h.div.class("flex flex-wrap items-center gap-1.5").children(
          h.label
            .class(
              query && "basis-1/2",
              "flex min-h-9 min-w-32 flex-1 items-center gap-2 rounded-md border border-line bg-surface px-2 focus-within:border-accent max-md:min-h-11",
            )
            .children(
              Icon(h, Search),
              h.input
                .class("w-0 flex-1 bg-transparent outline-none")
                .attrs({
                  type: "search",
                  placeholder: "Find in logs",
                  "aria-label": "Find in logs",
                  autocomplete: "off",
                })
                .disabled(!loaded)
                .value(query)
                .on("input", ({ value }) => Message.Searched({ query: value }))
                .on(
                  "keydown",
                  ({ key, shift }) =>
                    key === "Enter" ? Message.Moved({ back: shift }) : undefined,
                  { preventDefault: true },
                ),
              query &&
                h.span
                  .class("text-xs whitespace-nowrap text-ink-muted")
                  .attr("role", "status")
                  .children(count ? String(match + 1) + " of " + String(count) : "No matches"),
            ),
          query && move(true),
          query && move(false),
          h.div.class("ms-auto flex items-center gap-1.5").children(
            toggle("Wrap lines", WrapText, wrap, Message.Changed({ wrap: !wrap, times })),
            toggle("Timestamps", Clock, times, Message.Changed({ wrap, times: !times })),
            CopyButton(h, {
              key: "logs",
              props: {
                text: Redacted.make(
                  entries
                    .map(
                      (line) =>
                        (line.shortened ? "[Some output was shortened.]\n" : "") +
                        (times ? line.at + " " : "") +
                        (line.stderr ? "stderr " : "") +
                        line.text,
                    )
                    .join("\n"),
                ),
                label: "Copy",
                tone: "secondary",
                whenCopied: "Copied loaded lines",
                whenRefused: "Couldn't copy the logs.",
              },
            }),
          ),
        ),
        missing
          ? h.p
              .class("text-ink-muted")
              .children(
                "This container is no longer available. ",
                replacement &&
                  h.a.class(nav).attr("href", replacement.href).children("Open replacement logs"),
              )
          : problem
            ? h.p.class("text-danger").children(logProblems[problem])
            : null,
        h.div
          .class(
            "min-h-20 flex-1 overflow-auto overscroll-contain rounded-lg border border-line bg-fill px-2 py-1 font-mono text-xs leading-6 tabular-nums [overflow-anchor:none]",
          )
          .attrs({ tabindex: "0", role: "region", "aria-label": "Log output", "data-personal": "" })
          .onMount(position({ loading: Boolean(until), follow: !paused, revision, match, query }))
          .children(
            m.more &&
              available &&
              h.button
                .class(
                  "block w-full text-center font-sans text-sm text-accent-text hover:underline",
                )
                .attr("type", "button")
                .disabled(!online)
                .attr("aria-disabled", !online || until ? "true" : "false")
                .on("click", Message.Earlier())
                .children(until ? "Loading…" : "Load earlier lines"),
            m.noEarlier &&
              h.p
                .class("font-sans text-ink-muted")
                .children("No earlier lines available in the recent Docker logs."),
            !loaded && !problem && available && (online ? "Loading logs…" : "Machine offline."),
            loaded && !entries.length && "No log lines yet.",
            entries.map(({ text, stderr, at, shortened }, i) => {
              const time = new Date(at);
              const day = times ? date.format(time) : "";
              const changed = lastDay !== day;
              lastDay = day;

              return h.div.children(
                shortened &&
                  h.p.class("font-sans text-ink-muted").children("Some output was shortened."),
                changed && h.div.class("text-ink-muted").children(day),
                h.div
                  .class("flex gap-2")
                  .children(
                    times &&
                      h.time
                        .class("shrink-0 text-ink-muted")
                        .attr("datetime", at)
                        .children(clock.format(time)),
                    stderr &&
                      h.span.class("shrink-0 font-semibold text-ink-muted").children("stderr"),
                    h.span
                      .class(wrap ? "min-w-0 whitespace-pre-wrap wrap-anywhere" : "whitespace-pre")
                      .children(
                        i === row
                          ? [
                              text.slice(0, start),
                              h.mark
                                .class("bg-amber-200 text-black")
                                .children(text.slice(start, start + query.length)),
                              text.slice(start + query.length),
                            ]
                          : text,
                      ),
                  ),
              );
            }),
          ),
        h.div.class("flex min-h-10 items-center justify-between gap-1 text-ink-muted").children(
          h.span.children(
            available &&
              loaded &&
              status + " · " + String(entries.length) + (entries.length === 1 ? " line" : " lines"),
          ),
          online &&
            available &&
            paused &&
            !missing &&
            h.button
              .class(nav)
              .attr("type", "button")
              .on("click", Message.Latest())
              .children(Icon(h, ArrowDown), problem ? "Try again" : "Jump to latest"),
        ),
      );
  },
});
