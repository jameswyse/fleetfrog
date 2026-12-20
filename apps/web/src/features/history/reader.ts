import { Redacted } from "effect";

import { eventsPerWindow, windowSize } from "@fleetfrog/protocol/domain/history";

import { Message, part } from "./state.ts";

import type { Html } from "effect/ui/html";

import type {
  Counts,
  ProjectUsage,
  Event,
  SearchResults,
  SessionPage,
} from "@fleetfrog/protocol/domain/history";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import type { Model, Request, Search } from "./state.ts";

export const action =
  "min-h-10 rounded-md px-3 font-medium text-accent-text hover:bg-accent-soft disabled:opacity-60";

export const primary =
  "min-h-10 rounded-md bg-accent px-4 font-medium text-accent-ink hover:bg-accent-hover";

export const panel = "rounded-xl border border-line bg-surface p-4 sm:p-5";
export const row = "flex flex-wrap items-center justify-between gap-2";

const input =
  "mt-1 block min-h-10 w-full rounded-md border border-ink-muted bg-surface px-3 text-base sm:text-sm";

const number = new Intl.NumberFormat();
type H = Html.H<Message>;

export function projectName(snapshot: ProjectSnapshot | null, id: string) {
  const projects = snapshot?.projects ?? [];
  const project = projects.find((p) => p.projectId === id);

  if (!project) {
    return id;
  }

  const prefix = id.slice(0, 8);

  const ambiguous = projects.some((p) => p.projectId !== id && p.projectId.startsWith(prefix));

  return `${project.name} · ${ambiguous ? id : prefix}`;
}

export function searchForm(h: H, model: Model, data: ProjectSnapshot | null) {
  const projects = data?.projects ?? [];

  return h.form
    .class(panel + " flex flex-wrap items-end gap-3")
    .on("submit", Message.Searched())
    .children(
      h.label.class("min-w-0 grow basis-72 font-medium").children(
        "Exact text",
        h.textarea
          .class(input + " py-2")
          .attr("rows", "1")
          .attrs({
            required: "",
            maxlength: "4096",
            autocomplete: "off",
            spellcheck: "false",
            autocapitalize: "off",
            placeholder: "Result_50%/end.ts",
          })
          .value(Redacted.value(model.text))
          .on("input", ({ value }) => Message.Typed({ text: Redacted.make(value) })),
      ),
      h.label.class("min-w-0 grow basis-48 font-medium").children(
        "Project",
        h.select
          .class(input)
          .value(model.project)
          .on("change", ({ value }) => Message.Filtered({ project: value }))
          .children(
            h.option.attr("value", "").children("All projects"),
            model.project !== "" &&
              !projects.some((p) => p.projectId === model.project) &&
              h.option.attr("value", model.project).children(model.project),
            projects.map((p) =>
              h.option
                .key(p.projectId)
                .attr("value", p.projectId)
                .children(projectName(data, p.projectId)),
            ),
          ),
      ),
      h.button.class(primary).attr("type", "submit").children("Search"),
    );
}

function tokens(h: H, usage: Counts | ProjectUsage | null) {
  const project = usage && "sessions" in usage ? usage : null;

  return h.dl.class("grid grid-cols-2 gap-3 tabular-nums sm:grid-cols-4").children(
    (
      [
        ["Input", usage?.input],
        ["Of which cached", usage?.cached, project?.unknownCached],
        ["Output", usage?.output],
        ["Of which reasoning", usage?.reasoning, project?.unknownReasoning],
      ] as const
    ).map(([label, count, missing]) =>
      h.div.children(
        h.dt.class("text-xs text-ink-muted").children(label),
        h.dd
          .class("mt-1 text-base font-semibold")
          .children(
            count !== null && count !== undefined ? number.format(count) : "Unknown",
            missing !== undefined &&
              missing > 0 &&
              h.span
                .class("block text-xs font-normal text-changes")
                .children(`Sessions missing this count: ${number.format(missing)}`),
          ),
      ),
    ),
  );
}

export function totals(h: H, data: ProjectSnapshot | null, usage: readonly ProjectUsage[]) {
  return h.section.class(panel).children(
    h.h2.class("text-base font-semibold").children("Tokens by project"),
    usage.length === 0
      ? h.p
          .class("mt-2 text-ink-muted")
          .children(
            "No imported sessions yet. Open Sources and access to approve a repository copy.",
          )
      : h.div.children(
          h.p
            .class("mt-1 text-ink-muted")
            .children(
              "Known counts across all imported sessions. Missing or unresolved usage can leave totals incomplete.",
            ),
          h.ul.class("mt-3 divide-y divide-line").children(
            usage.map((item) =>
              h.li
                .key(item.project)
                .class("grid gap-3 py-4 lg:grid-cols-[2fr_3fr]")
                .children(
                  h.div.children(
                    h.h3.class("font-semibold").children(projectName(data, item.project)),
                    h.p
                      .class("text-xs text-ink-muted")
                      .children(`Sessions: ${number.format(item.sessions)}`),
                    (item.unknown > 0 || item.incomplete > 0 || item.unresolved > 0) &&
                      h.p
                        .class("mt-1 text-changes")
                        .children(
                          `Incomplete imports: ${number.format(item.incomplete)} · Unknown usage: ${number.format(item.unknown)} · Unresolved observations: ${number.format(item.unresolved)}`,
                        ),
                  ),
                  tokens(h, item),
                ),
            ),
          ),
        ),
  );
}

function marked(h: H, body: string, text: string) {
  const index = body.indexOf(text);

  return index < 0 || !text
    ? body
    : [
        body.slice(0, index),
        h.mark.class("bg-changes-soft font-semibold text-changes").children(text),
        body.slice(index + text.length),
      ];
}

export function matches(
  h: H,
  data: ProjectSnapshot | null,
  search: Search,
  results: typeof SearchResults.Type,
) {
  const text = Redacted.value(search.text);

  return h.section.class(panel).children(
    h.div
      .class(row)
      .children(
        h.h2
          .class("text-base font-semibold")
          .children(`Matches · Page ${search.cursors.length + 1}`),
        h.button.class(action).on("click", Message.Reset()).children("Clear search"),
      ),
    h.p
      .class("text-ink-muted whitespace-pre-wrap")
      .children(search.project ? projectName(data, search.project) : "All projects", " · ", text),
    results.hits.length === 0 &&
      h.p
        .class("mt-4")
        .children("No matches. Check the case and punctuation or try a shorter phrase."),
    h.ul.class("mt-3 divide-y divide-line").children(
      results.hits.map((hit) =>
        h.li.key(hit.id).children(
          h.button
            .class("block w-full rounded-md py-3 text-left hover:bg-accent-soft")
            .on(
              "click",
              Message.Opened({
                request: {
                  session: hit.session,
                  from: Math.max(0, hit.ordinal - 2),
                  window: {
                    ordinal: hit.ordinal,
                    offset: hit.offset < windowSize / 2 ? 0 : hit.offset - 80,
                  },
                },
              }),
            )
            .children(
              h.span
                .class("block font-medium text-accent-text")
                .children(
                  projectName(data, hit.project),
                  ` · ${hit.kind} · Event ${hit.ordinal + 1}`,
                  hit.incomplete ? " · Incomplete import" : "",
                ),
              h.span
                .class("mt-1 block font-mono text-[13px] whitespace-pre-wrap")
                .children(marked(h, hit.snippet, text)),
              h.span
                .class("mt-1 block text-xs text-ink-muted")
                .children("Open session ", hit.session),
            ),
        ),
      ),
    ),
    h.div.class(row).children(
      search.cursors.length > 0 &&
        h.button.class(action).on("click", Message.Newer()).children("Newer matches"),
      results.before !== null &&
        h.button
          .class(action)
          .on("click", Message.Older({ before: results.before }))
          .children("Older matches"),
    ),
  );
}

const labels = {
  session: "Session",
  context: "Context",
  user: "User",
  assistant: "Assistant",
  system: "System",
  developer: "Developer",
  call: "Tool call",
  result: "Tool result",
  notice: "Notice",
  gap: "Gap",
  usage: "Token observation",
};

function eventBody(h: H, event: Event, text: string) {
  if ("body" in event) {
    return h.div.children(
      "call" in event &&
        h.p
          .class("mb-2 font-mono text-xs text-ink-muted")
          .children(event.kind === "call" ? event.name + " · " : "", event.call),
      h.pre
        .class("max-h-80 overflow-auto rounded-md bg-fill p-3 text-[13px] whitespace-pre-wrap")
        .attrs({ tabindex: "0", role: "region", "aria-label": labels[event.kind] })
        .children(marked(h, event.body, text)),
    );
  }

  if (event.kind === "usage") {
    return h.div
      .class("space-y-2")
      .children(
        event.request && h.p.class("font-mono text-xs").children(event.request),
        event.last &&
          h.details.children(
            h.summary.class("cursor-pointer py-2").children("Last response"),
            tokens(h, event.last),
          ),
        event.total &&
          h.details.children(
            h.summary.class("cursor-pointer py-2").children("Cumulative counts"),
            tokens(h, event.total),
          ),
        !event.total && !event.last && "Unknown usage",
      );
  }

  return h.p
    .class("text-ink-muted")
    .children(
      event.kind === "gap"
        ? "The importer left out this event."
        : "The importer recorded a notice without its contents.",
    );
}

function bodyPages(h: H, request: Request, ordinal: number, length: number) {
  const start = request.window.ordinal === ordinal ? request.window.offset : 0;
  const end = Math.min(length, start + windowSize);

  const range = request.window.ordinal === ordinal ? h.p.ref(part).attr("tabindex", "-1") : h.p;

  const move = (label: string, offset: number) =>
    h.button
      .class(action)
      .on("click", Message.PartRequested({ request: { ...request, window: { ordinal, offset } } }))
      .children(label);

  return h.div
    .class(row)
    .children(
      range
        .class("scroll-mt-56 tabular-nums lg:scroll-mt-20")
        .children(
          `Characters ${number.format(start + 1)} to ${number.format(end)} of ${number.format(length)}`,
        ),
      h.div
        .class("flex flex-wrap")
        .children(
          start > 0 && move("Start", 0),
          start > 0 && move("Previous part", Math.max(0, start - windowSize)),
          end < length && move("Next part", end),
          end < length && move("End", length - windowSize),
        ),
    );
}

export function timeline(
  h: H,
  data: ProjectSnapshot | null,
  request: Request,
  page: typeof SessionPage.Type,
  text: string,
) {
  const { session, usage } = page;

  const move = (label: string, from: number) =>
    h.button
      .class(action)
      .on(
        "click",
        Message.Opened({ request: { ...request, from, window: { ordinal: from, offset: 0 } } }),
      )
      .children(label);

  return h.div.class("space-y-4").children(
    h.section.class(panel + " space-y-3").children(
      h.div.class(row).children(
        h.h2.class("text-base font-semibold").children(projectName(data, session.project)),
        h.button
          .class("min-h-10 rounded-md px-3 font-medium text-danger hover:bg-danger-soft")
          .on(
            "click",
            Message.Proposed({
              change: Redacted.make({ _tag: "Purge", session: request.session }),
            }),
          )
          .children("Delete session"),
      ),
      h.p.class("font-mono text-xs text-ink-muted").children(request.session),
      h.h3.class("font-medium").children("Session tokens"),
      tokens(h, page.reported ? usage : null),
      session.incomplete &&
        h.p.class("text-changes").children("Incomplete import. More events and usage may follow."),
      usage.unresolved > 0 &&
        h.p
          .class("text-changes")
          .children(`Unresolved observations: ${usage.unresolved}. Counts may be incomplete.`),
    ),
    h.div
      .class(row)
      .children(
        h.h2
          .class("font-medium")
          .children(
            `Events ${request.from + 1} to ${request.from + page.events.length} of ${session.events}`,
          ),
        request.from > 0 && move("Previous events", Math.max(0, request.from - eventsPerWindow)),
      ),
    h.ol.class("space-y-3").children(
      page.events.map(({ ordinal, event, length }) =>
        h.li
          .key(String(ordinal))
          .class(panel + " space-y-2")
          .children(
            h.div
              .class(row)
              .children(
                h.h3.class("font-semibold").children(`${ordinal + 1} · ${labels[event.kind]}`),
                h.span
                  .class("text-xs text-ink-muted")
                  .children([event.model, event.at].filter(Boolean).join(" · ")),
              ),
            length !== undefined &&
              (length > windowSize ||
                (request.window.ordinal === ordinal && request.window.offset > 0)) &&
              bodyPages(h, request, ordinal, length),
            eventBody(h, event, text),
          ),
      ),
    ),
    page.from !== null && move("Next events", page.from),
  );
}
