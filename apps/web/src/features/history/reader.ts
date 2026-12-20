import { DateTime, Option, Redacted } from "effect";

import { eventsPerWindow, windowSize } from "@fleetfrog/protocol/domain/history";

import { projectName, visibleSpaces } from "../privateProjects/projectLabels.ts";
import { Message, part, toolHeading } from "./state.ts";

import type { Html } from "effect/ui/html";

import type {
  Counts,
  HistoryTool,
  ProjectUsage,
  Event,
  SearchResults,
  SessionList,
  SessionPage,
  Usage,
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

export function toolName(tool: typeof HistoryTool.Type = "codex") {
  return tool === "claude-code" ? "Claude Code" : "Codex";
}

export function searchForm(h: H, model: Model, data: ProjectSnapshot | null) {
  const projects = data?.projects ?? [];

  return h.form
    .class(panel + " flex flex-wrap items-end gap-3")
    .on("submit", Message.Searched())
    .children(
      h.label.class("min-w-0 grow basis-72 font-medium").children(
        "Exact text (optional)",
        h.textarea
          .class(input + " py-2")
          .attr("rows", "1")
          .attrs({
            "aria-describedby": "history-search-hint",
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
      h.button
        .class(primary)
        .attr("type", "submit")
        .children(Redacted.value(model.text) ? "Search" : "Browse sessions"),
      h.p
        .class("w-full text-ink-muted")
        .attr("id", "history-search-hint")
        .children(
          "Search matches case and punctuation. Leave the text blank to browse by start time.",
        ),
    );
}

function tokenCount(count: number | null | undefined) {
  return count === null || count === undefined ? "Unknown" : number.format(count);
}

function tokens(h: H, usage: Counts | ProjectUsage | NonNullable<Usage["claude"]> | null) {
  const components = usage !== null && "uncached" in usage;
  const project = usage && "sessions" in usage ? usage : null;

  return h.dl.class("grid grid-cols-2 gap-3 tabular-nums sm:grid-cols-4").children(
    (
      [
        [components ? "Uncached input" : "Input", components ? usage.uncached : usage?.input],
        [components ? "Cache reads" : "Of which cached", usage?.cached, project?.unknownCached],
        ["Output", usage?.output],
        ["Of which reasoning", usage?.reasoning, project?.unknownReasoning],
      ] as const
    ).map(([label, count, missing]) =>
      h.div.children(
        h.dt.class("text-xs text-ink-muted").children(label),
        h.dd
          .class("mt-1 text-base font-semibold")
          .children(
            tokenCount(count),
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

function tokensByModel(h: H, name: string, rows: ProjectUsage["byModel"]) {
  if (!rows?.length) {
    return null;
  }

  const cell = (label: string, count: number | null) =>
    h.td
      .class("py-2 @max-2xl:min-w-fit @max-2xl:flex-1 @max-2xl:text-start @2xl:ps-2")
      .children(
        h.span
          .class("block text-xs text-ink-muted @2xl:hidden")
          .attr("aria-hidden", "true")
          .children(label),
        tokenCount(count),
      );

  return h.details.class("@container min-w-0 lg:col-span-2").children(
    h.summary
      .class("cursor-pointer py-2 font-medium text-accent-text")
      .children("Tokens by model", h.span.class("sr-only").children(` for ${name}`)),
    h.table.class("w-full text-end tabular-nums @max-2xl:block @2xl:table-fixed").children(
      h.caption.class("sr-only").children(`Tokens by model for ${name}`),
      h.thead
        .class("@max-2xl:sr-only")
        .children(
          h.tr
            .class("text-xs text-ink-muted")
            .children(
              h.th
                .attr("scope", "col")
                .class("w-2/5 py-2 text-start font-medium")
                .children("Model"),
              h.th.attr("scope", "col").class("font-medium").children("Input"),
              h.th.attr("scope", "col").class("font-medium").children("Output"),
            ),
        ),
      h.tbody.class("@max-2xl:block").children(
        rows.map((item) =>
          h.tr
            .class(
              "border-t border-line align-top @max-2xl:flex @max-2xl:flex-wrap @max-2xl:gap-x-3",
            )
            .children(
              h.th
                .attr("scope", "row")
                .class("pt-2 text-start font-medium @max-2xl:w-full @2xl:pe-2 @2xl:pb-2")
                .children(item.model ?? "Model unknown"),
              cell("Input", item.input),
              cell("Output", item.output),
            ),
        ),
      ),
    ),
    rows.some((item) => item.model === null) &&
      h.p
        .class("mt-1 text-xs text-ink-muted")
        .children(
          "Model unknown includes tokens with no recorded model or no clear match to a response.",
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
            "No imported sessions yet. Open Sources and access to approve Codex or Claude Code for a repository copy.",
          )
      : h.div.children(
          h.p
            .class("mt-1 text-ink-muted")
            .children(
              "Known counts across all imported sessions. Missing or unresolved usage can leave totals incomplete.",
            ),
          h.ul.class("mt-3 divide-y divide-line").children(
            usage.map((item) => {
              const name = projectName(data, item.project);

              return h.li
                .key(item.project)
                .class("grid gap-3 py-4 lg:grid-cols-[2fr_3fr]")
                .children(
                  h.div.children(
                    h.h3.class("font-semibold").children(name),
                    h.p
                      .class("text-xs text-ink-muted")
                      .children(`Sessions: ${number.format(item.sessions)}`),
                    (item.unknown > 0 || item.incomplete > 0 || item.unresolved > 0) &&
                      h.p
                        .class("mt-1 text-changes")
                        .children(
                          `Incomplete imports: ${number.format(item.incomplete)} · Unknown usage: ${number.format(item.unknown)} · Unresolved observations: ${number.format(item.unresolved)}`,
                        ),
                    h.button
                      .class(action + " -ml-3 mt-1")
                      .on("click", Message.BrowsedProject({ project: item.project }))
                      .children(
                        "Browse sessions",
                        h.span.class("sr-only").children(` for ${name}`),
                      ),
                  ),
                  tokens(h, item),
                  tokensByModel(h, name, item.byModel),
                );
            }),
          ),
        ),
  );
}

function bodyDirection(kind: string) {
  return kind === "call" || kind === "session" ? "ltr" : "auto";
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

type ResultPage = typeof SessionList.Type | typeof SearchResults.Type;
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const resultButton = "block w-full rounded-md py-3 text-left hover:bg-accent-soft";

function importedFrom(data: ProjectSnapshot | null, machine: string) {
  const label = data?.machines.find((m) => m.machineId === machine)?.label;

  return label ? `${label} · ${machine}` : machine;
}

export function eventPage(session: Request["session"], from: number) {
  return { session, from, window: { ordinal: from, offset: 0 } };
}

function openSession(session: Request["session"], from: number | "latest") {
  return Message.Opened({
    request: from === "latest" ? { session, window: from } : eventPage(session, from),
  });
}

function sessionRow(
  h: H,
  data: ProjectSnapshot | null,
  search: Search,
  item: (typeof SessionList.Type.sessions)[number],
) {
  const started = item.startedAt && Option.getOrNull(DateTime.make(item.startedAt));

  return h.li.key(item.session).children(
    h.button
      .class(resultButton)
      .on("click", openSession(item.session, "latest"))
      .children(
        h.span.class("sr-only").children("Open session "),
        h.span.class("flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1").children(
          h.span
            .class("min-w-0 flex-1 basis-64 font-medium text-accent-text")
            .attr("dir", "auto")
            .children(item.preview?.trim() || "No prompt to preview"),
          h.span
            .class("text-xs tabular-nums text-ink-muted")
            .children(
              started ? date.format(DateTime.toEpochMillis(started)) : "Start time unknown",
            ),
        ),
        !search.project &&
          h.span.class("mt-1 block font-medium").children(projectName(data, item.project)),
        h.span
          .class("mt-1 block text-xs text-ink-muted")
          .children(
            item.incomplete &&
              h.span.class("font-medium text-changes").children("Incomplete import · "),
            `${toolName(item.tool)} · Events: ${number.format(item.events)} · Imported from ${importedFrom(data, item.machine)} · Session …${item.session.slice(-8)}`,
            item.folder &&
              h.span
                .attr("dir", "ltr")
                .class("block font-mono")
                .children(visibleSpaces(item.folder)),
          ),
      ),
  );
}

export function resultCount(page: ResultPage, index: number) {
  if ("sessions" in page) {
    return page.sessions.length === 0
      ? "No sessions."
      : `Sessions on page ${number.format(index)}: ${number.format(page.sessions.length)}.`;
  }

  return page.hits.length === 0
    ? "No matches."
    : `Matches on page ${number.format(index)}: ${number.format(page.hits.length)}.`;
}

export function searchResults(
  h: H,
  data: ProjectSnapshot | null,
  search: Search,
  results: ResultPage,
) {
  const text = Redacted.value(search.text);
  const browsing = "sessions" in results;

  const rows = browsing
    ? results.sessions.map((item) => sessionRow(h, data, search, item))
    : results.hits.map((hit) =>
        h.li.key(hit.id).children(
          h.button
            .class(resultButton)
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
                  ` · ${toolName(hit.tool)} · ${hit.kind} · Event ${hit.ordinal + 1}`,
                  hit.incomplete ? " · Incomplete import" : "",
                ),
              h.span
                .class("mt-1 block font-mono text-[0.8125rem] whitespace-pre-wrap")
                .attr("dir", bodyDirection(hit.kind))
                .children(marked(h, hit.snippet, text)),
              h.span
                .class("mt-1 block text-xs text-ink-muted")
                .children("Open session ", hit.session),
            ),
        ),
      );

  return h.section.class(panel).children(
    h.div.class(row).children(
      h.h2
        .class("text-base font-semibold")
        .children(
          `${browsing ? "Sessions" : "Matches"} · Page ${number.format(search.cursors.length + 1)}`,
        ),
      h.button
        .class(action)
        .on("click", Message.Reset())
        .children(browsing ? "Close list" : "Clear search"),
    ),
    h.p
      .class("text-ink-muted whitespace-pre-wrap")
      .children(
        search.project ? projectName(data, search.project) : "All projects",
        " · ",
        browsing ? "Newest first by start time" : text,
      ),
    rows.length === 0
      ? h.p
          .class("mt-4")
          .children(
            browsing
              ? "No sessions here. Check Sources and access or try another project."
              : "No matches. Check the case and punctuation or try a shorter phrase.",
          )
      : h.ul.class("mt-3 divide-y divide-line").children(rows),
    h.div.class(row).children(
      search.cursors.length > 0 &&
        h.button
          .class(action)
          .on("click", Message.Newer())
          .children(browsing ? "Newer sessions" : "Newer matches"),
      results.before !== null &&
        h.button
          .class(action)
          .on("click", Message.Older({ before: results.before }))
          .children(browsing ? "Older sessions" : "Older matches"),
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

function toolLink(
  h: H,
  request: Extract<Request, { from: number }>,
  { ordinal, event, counterpart }: (typeof SessionPage.Type.events)[number],
) {
  if (counterpart === undefined || !("call" in event)) {
    return null;
  }

  if (counterpart === "ambiguous") {
    return h.p
      .class("text-ink-muted")
      .children("The call ID repeats or the result came before the call.");
  }

  if (counterpart === "missing") {
    return h.p
      .class("text-ink-muted")
      .children(
        event.kind === "call"
          ? "No result recorded for this call."
          : "No call recorded for this result.",
      );
  }

  const destination = number.format(counterpart + 1);

  return h.button
    .class(action)
    .on("click", Message.Followed({ origin: { request, ordinal }, ordinal: counterpart }))
    .children(
      event.kind === "call"
        ? `View tool result · Event ${destination}`
        : `View tool call · Event ${destination}`,
    );
}

function executorReferences(
  h: H,
  { executorCalls, ordinal }: (typeof SessionPage.Type.events)[number],
) {
  if (!executorCalls) {
    return null;
  }

  const event = number.format(ordinal + 1);

  const references = executorCalls.map((id, index) =>
    h.label
      .key(id)
      .class("inline-block min-w-0 max-w-full")
      .children(
        h.span
          .class("sr-only")
          .children(`Executor call reference ${number.format(index + 1)} for event ${event}`),
        h.input
          .attrs({ type: "text", readonly: "", dir: "ltr", spellcheck: "false", translate: "no" })
          .class(
            "min-h-9 max-w-full rounded-md border border-ink-muted bg-fill px-2 font-mono text-base sm:text-sm",
          )
          .value(id),
      ),
  );

  if (references.length === 1) {
    return h.p
      .class("flex flex-wrap items-center gap-2")
      .children("Search Executor Activity for", references[0]);
  }

  return h.details.children(
    h.summary
      .class("cursor-pointer py-2 font-medium text-accent-text")
      .children(
        `Executor call references · ${number.format(references.length)}`,
        h.span.class("sr-only").children(` for event ${event}`),
      ),
    h.p.children("Paste a reference into Executor Activity."),
    h.div.class("mt-2 flex flex-wrap gap-2").children(references),
  );
}

function eventBody(h: H, event: Event, text: string) {
  if ("body" in event) {
    return h.div.children(
      "call" in event &&
        h.p
          .class("mb-2 font-mono text-xs text-ink-muted")
          .children(event.kind === "call" ? event.name + " · " : "", event.call),
      h.pre
        .class("max-h-80 overflow-auto rounded-md bg-fill p-3 text-[0.8125rem] whitespace-pre-wrap")
        .attrs({
          dir: bodyDirection(event.kind),
          tabindex: "0",
          role: "region",
          "aria-label": labels[event.kind],
        })
        .children(marked(h, event.body, text)),
    );
  }

  if (event.kind === "usage") {
    const response = event.claude ?? event.last;

    return h.div
      .class("space-y-2")
      .children(
        event.request && h.p.class("font-mono text-xs").children(event.request),
        response &&
          h.details.children(
            h.summary
              .class("cursor-pointer py-2")
              .children(
                event.claude
                  ? event.claude.advisor === undefined
                    ? "Response usage"
                    : "Advisor usage"
                  : "Last response",
              ),
            tokens(h, response),
            event.claude &&
              h.p
                .class("mt-1 text-ink-muted")
                .children(
                  `Cache writes: ${tokenCount(event.claude.cacheWrite)}. Session input includes cache reads and writes. Repeated blocks count once.`,
                ),
          ),
        event.total &&
          h.details.children(
            h.summary.class("cursor-pointer py-2").children("Cumulative counts"),
            tokens(h, event.total),
          ),
        !event.total && !response && "Unknown usage",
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

function bodyPages(
  h: H,
  request: Extract<Request, { from: number }>,
  ordinal: number,
  length: number,
) {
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

function sessionProjects(
  h: H,
  data: ProjectSnapshot | null,
  id: Request["session"],
  { project, importProject, requiredProjects }: (typeof SessionPage.Type)["session"],
) {
  if (!importProject) {
    return null;
  }

  const others = data?.projects.filter((p) => p.projectId !== project) ?? [];

  const propose = (destination: string) =>
    Message.Proposed({
      change: Redacted.make({ _tag: "Move", session: id, from: project, project: destination }),
    });

  return [
    project !== importProject &&
      h.p
        .class("text-ink-muted")
        .children(`Originally imported into ${projectName(data, importProject)}`),
    requiredProjects &&
      requiredProjects.length > 1 &&
      h.p
        .class("text-ink-muted")
        .children(
          `Readers need access to ${new Intl.ListFormat().format(requiredProjects.map((item) => projectName(data, item)))}.`,
        ),
    others.length > 0 &&
      h.details.children(
        h.summary
          .class("cursor-pointer py-2 font-medium text-accent-text")
          .children("Move session"),
        h.p.class("text-ink-muted").children("Choose a project to review the move."),
        h.ul.class("mt-2").children(
          others.map(({ projectId }) =>
            h.li.key(projectId).children(
              h.button
                .class(action + " max-w-full py-2 text-start")
                .on("click", propose(projectId))
                .children(`Move to ${projectName(data, projectId)}`),
            ),
          ),
        ),
      ),
  ];
}

export function timeline(
  h: H,
  data: ProjectSnapshot | null,
  selection: Request,
  page: typeof SessionPage.Type,
  text: string,
) {
  const { session, usage } = page;

  const request =
    "from" in selection ? selection : eventPage(selection.session, page.events[0]?.ordinal ?? 0);

  const move = (label: string, from: number | "latest") =>
    h.button.class(action).on("click", openSession(request.session, from)).children(label);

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
      h.div
        .class("space-y-1 text-ink-muted")
        .children(
          h.p.children(
            `${toolName(session.tool)} · Imported from ${importedFrom(data, session.machine)}`,
          ),
          h.p.children(
            "FleetFrog session ID ",
            h.code.attr("dir", "ltr").class("text-xs").children(request.session),
          ),
          session.tool === "claude-code" &&
            session.nativeSession &&
            h.p.children(
              "Claude Code session ID ",
              h.code.attr("dir", "ltr").class("text-xs").children(session.nativeSession),
            ),
        ),
      sessionProjects(h, data, request.session, session),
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
            session.events === 0
              ? "No events imported yet."
              : `Events ${request.from + 1} to ${request.from + page.events.length} of ${session.events}`,
          ),
        h.div
          .class("flex flex-wrap")
          .children(
            request.from > eventsPerWindow && move("First events", 0),
            request.from > 0 &&
              move("Previous events", Math.max(0, request.from - eventsPerWindow)),
          ),
      ),
    h.ol.class("space-y-3").children(
      page.events.map((entry) => {
        const { ordinal, event, length } = entry;

        const heading =
          "call" in event ? h.h3.ref(toolHeading.at(ordinal)).attr("tabindex", "-1") : h.h3;

        return h.li
          .key(String(ordinal))
          .class(panel + " space-y-2")
          .children(
            h.div
              .class(row)
              .children(
                heading
                  .class("scroll-mt-56 scroll-mb-64 font-semibold lg:scroll-mt-20")
                  .children(`${number.format(ordinal + 1)} · ${labels[event.kind]}`),
                h.span
                  .class("text-xs text-ink-muted")
                  .children([event.model, event.at].filter(Boolean).join(" · ")),
              ),
            length !== undefined &&
              (length > windowSize ||
                (request.window.ordinal === ordinal && request.window.offset > 0)) &&
              bodyPages(h, request, ordinal, length),
            toolLink(h, request, entry),
            executorReferences(h, entry),
            eventBody(h, event, text),
          );
      }),
    ),
    page.from !== null &&
      h.div
        .class(row)
        .children(
          move("Next events", page.from),
          page.from + eventsPerWindow < session.events && move("Latest events", "latest"),
        ),
  );
}
