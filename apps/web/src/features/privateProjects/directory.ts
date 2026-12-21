import { gitHost, logoPaths } from "#/ui/gitHost.ts";

import { repositoryTarget, serviceTarget } from "./destinations.ts";
import { icon, mark, serviceMarks } from "./directoryIcons.ts";
import { Message, Page, action, subtle, locked, editing } from "./directoryModel.ts";
import { groupedProjects } from "./groups.ts";
import { visibleSpaces } from "./projectLabels.ts";
import { draft, serviceKind } from "./referenceDraft.ts";

import type { Html } from "effect/ui/html";

import type {
  Project,
  ProjectCopy,
  ProjectLink,
  ProjectReference,
  ProjectSnapshot,
} from "@fleetfrog/protocol/projects";

import type { Model, Snapshot } from "./directoryModel.ts";

const observed = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "long" });

function copyButton(h: Html.H<Message>, path: string) {
  return h.button
    .class(subtle)
    .attrs({ "aria-label": "Copy path " + path, title: "Copy path" })
    .on("click", Message.Copy({ path }))
    .children(icon(h, "copy"));
}

const controlCharacter = /[\p{Cc}\p{Zl}\p{Zp}]/u;

function copyRow(h: Html.H<Message>, copy: ProjectCopy) {
  const multiline = controlCharacter.test(copy.path);

  return h.li
    .class("grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-4")
    .children(
      h.div.children(
        h.p.class("font-medium").children(copy.machine),
        h.p
          .class(copy.online ? "text-clean" : "text-ink-muted")
          .children(copy.online ? "Online" : "Offline"),
      ),
      h.div
        .class("min-w-0 space-y-1")
        .children(
          h.div
            .class("flex items-center gap-2")
            .children(
              h.code
                .class("min-w-0 whitespace-pre-wrap text-[13px]")
                .children(multiline ? JSON.stringify(copy.path) : copy.path),
              !multiline && copyButton(h, copy.path),
            ),
          copy.archived && h.p.children("Archived"),
          copy.worktree !== null &&
            h.p.children("Main worktree ", h.code.children(visibleSpaces(copy.worktree))),
          copy.branch !== null && h.p.children("Branch ", h.code.children(copy.branch)),
          h.p
            .class("text-xs text-ink-muted tabular-nums")
            .children(
              "Observed ",
              h.time
                .attr("datetime", copy.observedAt)
                .children(observed.format(new Date(copy.observedAt))),
            ),
        ),
    );
}

function editButton(h: Html.H<Message>, name: string, message: Message, blocked: boolean) {
  return h.button
    .class(subtle)
    .attrs({ "aria-label": "Edit " + name, title: "Edit " + name })
    .disabled(blocked)
    .on("click", message)
    .children(icon(h, "edit"));
}

function resource(
  h: Html.H<Message>,
  title: string,
  id: string,
  href?: string,
  providerName?: string,
) {
  return h.div.class("min-w-0 flex-1").children(
    href
      ? h.a
          .class("font-semibold hover:text-accent-text hover:underline underline-offset-4")
          .attrs({ href, target: "_blank", rel: "noopener noreferrer" })
          .children(
            title,
            h.span
              .class("ml-1 inline-block align-text-bottom text-ink-muted")
              .children(icon(h, "open")),
            h.span
              .class("sr-only")
              .children(" · ", providerName, " · ", id, " (opens in a new tab)"),
          )
      : h.strong.class("font-semibold").children(title),
    h.p.class("mt-0.5 text-[13px] text-ink-muted").attr("dir", "ltr").children(id),
  );
}

const row = "flex items-center gap-3 px-4 py-3.5 sm:gap-5 sm:px-5";
const provider = "flex w-24 shrink-0 items-center gap-2 text-[13px] text-ink-muted lg:w-32";

function repositoryRow(h: Html.H<Message>, model: Model, link: ProjectLink) {
  const remote = repositoryTarget(link.key);

  const host = remote
    ? gitHost({ _tag: "Remote", host: remote.host, path: remote.path }, "exact")
    : null;

  const title =
    link.title ||
    remote?.path.split("/").at(-1) ||
    link.copies[0]?.path.split("/").at(-1) ||
    "Local repository";

  const count = link.copies.length;

  const expanded = model.expanded.includes(link.linkId);
  const providerName = host?.name ?? (link.key.startsWith("root:") ? "Local" : "Git");

  return h.li
    .key(link.linkId)
    .class("px-4 py-3 sm:px-5")
    .children(
      h.div.class("flex flex-wrap items-center gap-x-3 sm:gap-x-5").children(
        h.span
          .class("inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-canvas")
          .attr("title", providerName)
          .children(host?.logo ? mark(h, logoPaths[host.logo], "text-ink") : icon(h, "folder")),
        resource(
          h,
          title,
          remote ? remote.host + "/" + remote.path : link.key,
          remote?.href,
          providerName,
        ),
        model.managing &&
          editButton(
            h,
            "link for " + link.key,
            Message.Correct({ linkId: link.linkId }),
            locked(model),
          ),
        h.div.class("max-sm:ml-11 max-sm:w-full").children(
          count === 0
            ? h.span.class("text-xs text-ink-muted").children("No known copies")
            : h.button
                .class(
                  "group flex min-h-9 items-center gap-1 rounded-md text-[13px] text-ink-muted hover:text-accent-text sm:px-2",
                )
                .attrs({
                  "aria-label": `${count} ${count === 1 ? "copy" : "copies"} of ${title}`,
                  "aria-expanded": expanded ? "true" : "false",
                })
                .on("click", Message.ToggledCopies({ linkId: link.linkId }))
                .children(
                  count === 1 ? "1 copy" : String(count) + " copies",
                  h.span.class("group-aria-expanded:rotate-180").children(icon(h, "down")),
                ),
        ),
      ),
      expanded &&
        count > 0 &&
        h.ul
          .class("mt-2 min-w-0 divide-y divide-line border-t border-line sm:ml-13")
          .children(link.copies.map((copy) => copyRow(h, copy))),
    );
}

export function referenceContext(item: ProjectReference) {
  return [
    item.resource && "Resource: " + visibleSpaces(item.resource),
    item.environment && "Environment: " + visibleSpaces(item.environment),
  ]
    .filter(Boolean)
    .join(" · ");
}

function referenceRow(
  h: Html.H<Message>,
  model: Model,
  item: ProjectReference,
  snapshot: ProjectSnapshot,
) {
  const { target, label } = item;

  const scope = referenceContext(item);

  const edit = (identifier: string) =>
    model.managing &&
    editButton(
      h,
      [label, identifier, scope].filter(Boolean).join(" · "),
      Message.Opened({ page: Page.Reference({ value: draft(item) }) }),
      locked(model),
    );

  const li = h.li.key(item.linkId).class(row);

  if (target._tag === "Folder") {
    const machine = snapshot.machines.find((m) => m.machineId === target.machineId);

    const unique =
      machine && snapshot.machines.filter((m) => m.label === machine.label).length === 1;

    const name = unique
      ? machine.label
      : (machine?.label ?? "Unavailable") + " · " + target.machineId;

    return li.children(
      h.div.class("flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 lg:gap-x-5").children(
        h.span
          .class(provider + " max-sm:w-full")
          .attr("title", target.machineId)
          .children(icon(h, "machine"), name),
        h.div
          .class("min-w-0 flex-1")
          .children(
            h.strong.class("font-semibold").children(label),
            scope && h.span.class("ml-2 text-xs text-ink-muted").children(scope),
            h.code
              .class("mt-0.5 block whitespace-pre-wrap text-[13px] text-ink-muted")
              .attr("dir", "ltr")
              .children(target.path),
          ),
      ),
      copyButton(h, target.path),
      edit(name + " · " + target.path),
    );
  }

  const brand = serviceMarks[serviceKind(target)];
  const { id, href } = serviceTarget(target);

  return li.children(
    h.span
      .class("inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-canvas")
      .attr("title", brand.name)
      .children(mark(h, brand.path, brand.tone), h.span.class("sr-only").children(brand.name)),
    resource(h, label, id, href, brand.name),
    scope &&
      h.span
        .class("max-w-[30%] rounded-md bg-canvas px-2 py-1 text-xs text-ink-muted")
        .children(scope),
    edit(brand.name + " · " + id),
  );
}

export function directory(
  h: Html.H<Message>,
  model: Model,
  project: Project,
  snapshot: ProjectSnapshot,
) {
  const services = project.references.filter((item) => item.target._tag !== "Folder");
  const folders = project.references.filter((item) => item.target._tag === "Folder");
  const { managing } = model;

  const section = (
    name: string,
    rows: ReadonlyArray<ReturnType<typeof repositoryRow>>,
    add: string,
    page: typeof Page.Type,
  ) =>
    h.section
      .class("space-y-2")
      .children(
        h.div
          .class("flex min-h-9 flex-wrap items-center justify-between gap-x-2")
          .children(
            h.h3
              .class("flex items-baseline gap-2 font-semibold")
              .children(
                name,
                h.span
                  .class("text-xs font-normal text-ink-muted tabular-nums")
                  .children(String(rows.length)),
              ),
            (managing || !rows.length) &&
              h.button
                .class(action)
                .disabled(locked(model))
                .on("click", Message.Opened({ page }))
                .children(icon(h, "plus"), add),
          ),
        rows.length
          ? h.ul
              .class("divide-y divide-line rounded-xl border border-line bg-surface")
              .children(rows)
          : h.p
              .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
              .children("No " + name.toLowerCase() + " linked yet."),
      );

  return h.div.class("space-y-6").children(
    section(
      "Repositories",
      project.links.map((link) => repositoryRow(h, model, link)),
      "Link repositories",
      Page.LinkMany(),
    ),
    section(
      "Services",
      services.map((item) => referenceRow(h, model, item, snapshot)),
      "Add service",
      Page.Reference({ value: { ...draft(), kind: "Jira" } }),
    ),
    section(
      "Working folders",
      folders.map((item) => referenceRow(h, model, item, snapshot)),
      "Add folder",
      Page.Reference({ value: draft() }),
    ),
  );
}

export function sidebar(h: Html.H<Message>, model: Model, snapshot: Snapshot) {
  const blocked = locked(model) || (editing(model) && model.page._tag !== "Groups");

  return h.nav.attr("aria-label", "Project directory").children(
    h.div.class("flex min-h-14 items-center gap-0.5 px-4 md:px-5").children(
      h.button
        .class("flex min-h-10 items-center gap-2 font-semibold md:hidden")
        .attr("aria-expanded", model.sidebar ? "true" : "false")
        .on("click", Message.ToggledSidebar())
        .children("Projects", icon(h, "down")),
      h.span.class("hidden font-semibold md:block").children("Projects"),
      h.button
        .class(subtle + " ml-auto")
        .attrs({ "aria-label": "Manage groups", title: "Manage groups" })
        .disabled(blocked)
        .on("click", Message.Opened({ page: Page.Groups() }))
        .children(icon(h, "groups")),
      h.button
        .class(subtle)
        .attrs({ "aria-label": "Create project", title: "Create project" })
        .disabled(blocked)
        .on("click", Message.Opened({ page: Page.Create() }))
        .children(icon(h, "plus")),
    ),
    h.div.class((model.sidebar ? "" : "hidden ") + "space-y-3 px-3 pb-4 md:block").children(
      h.label
        .class(
          "mx-1 flex min-h-9 items-center gap-2 rounded-md border border-line bg-canvas px-2.5 text-ink-muted focus-within:ring-2 focus-within:ring-accent",
        )
        .children(
          icon(h, "search"),
          h.input
            .class("w-full min-w-0 bg-transparent text-base text-ink outline-none sm:text-sm")
            .attrs({
              type: "search",
              "aria-label": "Search projects",
              placeholder: "Search projects",
            })
            .value(model.filter)
            .on("input", ({ value }) => Message.Filtered({ filter: value })),
        ),
      groupedProjects(h, model, snapshot, { blocked }),
    ),
  );
}
