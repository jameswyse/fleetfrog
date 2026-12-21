import { Html } from "effect/ui/html";

import { gitHost, logoPaths } from "#/ui/gitHost.ts";

import { repositoryTarget, serviceTarget } from "./destinations.ts";
import { icon, mark, serviceMarks } from "./directoryIcons.ts";
import { Message, Page, action, subtle, locked, editing } from "./directoryModel.ts";
import { projectName, visibleSpaces } from "./projectLabels.ts";
import { draft } from "./referenceDraft.ts";

import type {
  Project,
  ProjectCopy,
  ProjectLink,
  ProjectReference,
  ProjectSnapshot,
} from "@fleetfrog/protocol/projects";

import type { Model } from "./directoryModel.ts";

export const chooser = Html.ref("Create or import project", "button");
const observed = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "long" });

function copyButton(h: Html.H<Message>, path: string) {
  return h.button
    .class(subtle)
    .attrs({ "aria-label": "Copy path " + path, title: "Copy path" })
    .on("click", Message.Copy({ path }))
    .children(icon(h, "copy"));
}

const controlCharacter = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export function copyRow(h: Html.H<Message>, copy: ProjectCopy) {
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
        .class("space-y-1")
        .children(
          h.div
            .class("flex items-center gap-2")
            .children(
              h.code
                .class("whitespace-pre-wrap text-[13px]")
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

  return h.li
    .key(link.linkId)
    .class("grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 px-4 py-3.5 sm:px-5")
    .children(
      h.div
        .class(
          "col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 lg:gap-x-5 sm:col-span-1",
        )
        .children(
          h.span
            .class(provider + " max-sm:w-full")
            .children(
              host?.logo ? mark(h, logoPaths[host.logo], "text-ink") : icon(h, "folder"),
              host?.name ?? (link.key.startsWith("root:") ? "Local" : "Git"),
            ),
          resource(
            h,
            title,
            remote ? remote.host + "/" + remote.path : link.key,
            remote?.href,
            host?.name,
          ),
        ),
      model.managing &&
        h.div
          .class("col-start-3 row-start-1 sm:col-start-2")
          .children(
            editButton(
              h,
              "link for " + link.key,
              Message.Correct({ linkId: link.linkId }),
              locked(model),
            ),
          ),

      count === 0
        ? h.span
            .class("row-start-2 mt-1 text-xs text-ink-muted sm:col-start-3 sm:row-start-1 sm:mt-0")
            .children("No known copies")
        : h.details.class("group contents").children(
            h.summary
              .attr("aria-label", `${count} ${count === 1 ? "copy" : "copies"} of ${title}`)
              .class(
                "row-start-2 flex min-h-9 cursor-pointer list-none items-center gap-1 justify-self-start rounded-md text-[13px] text-ink-muted hover:text-accent-text sm:col-start-3 sm:row-start-1 sm:px-2",
              )
              .children(
                count === 1 ? "1 copy" : String(count) + " copies",
                h.span.class("group-open:rotate-180").children(icon(h, "down")),
              ),
            h.ul
              .class("col-span-full mt-2 divide-y divide-line border-t border-line")
              .children(link.copies.map((copy) => copyRow(h, copy))),
          ),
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

  const brand = serviceMarks[target._tag];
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
      Page.Reference({ value: { ...draft(), kind: "JiraBoard" } }),
    ),
    section(
      "Working folders",
      folders.map((item) => referenceRow(h, model, item, snapshot)),
      "Add folder",
      Page.Reference({ value: draft() }),
    ),
  );
}

export function sidebar(h: Html.H<Message>, model: Model, snapshot: ProjectSnapshot) {
  const blocked = locked(model) || editing(model);
  const query = model.filter.trim().toLowerCase();
  const matches = snapshot.projects.filter((p) => p.name.toLowerCase().includes(query));

  const choice = (name: string, page: typeof Page.Type) =>
    h.button
      .class("block min-h-10 w-full rounded-md px-3 text-left hover:bg-accent-soft")
      .disabled(blocked)
      .on("click", Message.Opened({ page }))
      .children(name);

  return h.nav
    .attr("aria-label", "Project directory")
    .on("keydown", ({ key }) =>
      model.menu && key === "Escape" ? Message.Menu({ open: false }) : undefined,
    )
    .children(
      h.div.class("flex min-h-14 items-center justify-between gap-2 px-4 md:px-5").children(
        h.button
          .class("flex min-h-10 items-center gap-2 font-semibold md:hidden")
          .attr("aria-expanded", model.sidebar ? "true" : "false")
          .on("click", Message.ToggledSidebar())
          .children("Projects", icon(h, "down")),
        h.span.class("hidden font-semibold md:block").children("Projects"),
        h.button
          .ref(chooser)
          .class(subtle)
          .attrs({
            "aria-label": "Create or import project",
            "aria-expanded": model.menu ? "true" : "false",
            title: "Create or import project",
          })
          .disabled(blocked)
          .on("click", Message.Menu({ open: !model.menu }))
          .children(icon(h, "plus")),
      ),
      model.menu &&
        h.div
          .class("mx-3 mb-3 rounded-lg border border-line bg-surface p-1 shadow-sm")
          .children(
            choice("Create project", Page.Create()),
            choice("Import from inventory", Page.Import()),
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
        h.div.class("max-h-64 space-y-1 overflow-y-auto md:max-h-[calc(100dvh-14rem)]").children(
          !matches.length &&
            query !== "" &&
            h.p.class("px-2 py-3 text-ink-muted").children("No matching projects."),
          matches.map((p) => {
            const active =
              p.projectId === model.projectId &&
              model.page._tag !== "Create" &&
              model.page._tag !== "Import";

            const duplicate = snapshot.projects.some(
              (other) => other.name === p.name && other.projectId !== p.projectId,
            );

            return h.button
              .key(p.projectId)
              .class(
                "flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left disabled:opacity-70 " +
                  (active ? "bg-accent-soft font-medium text-accent-text" : "hover:bg-canvas"),
              )
              .attrs({ "aria-current": active ? "page" : undefined })
              .disabled(blocked)
              .on("click", Message.Selected({ projectId: p.projectId }))
              .children(
                icon(h, "project"),
                duplicate ? projectName(snapshot, p.projectId) : p.name,
              );
          }),
        ),
        h.details
          .class("px-3 text-xs text-ink-muted")
          .children(
            h.summary.class("cursor-pointer py-2 font-medium").children("Project updates"),
            h.label
              .class("flex min-h-9 items-center gap-2")
              .children(
                h.input
                  .attr("type", "checkbox")
                  .checked(model.slower)
                  .disabled(blocked)
                  .on("change", Message.ToggledRefresh()),
                "Refresh every minute",
              ),
            h.p.children("Otherwise, projects update every 2 seconds."),
          ),
      ),
    );
}
