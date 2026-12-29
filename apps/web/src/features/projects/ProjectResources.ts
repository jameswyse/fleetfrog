import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { MachineIcons } from "#/rpc/Hub.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  OpenContextMenu,
  openInNewTab,
  type MenuArea,
  type MenuSections,
} from "#/ui/ContextMenu.ts";
import { CopyIconButton } from "#/ui/CopyIconButton.ts";
import { copyText } from "#/ui/copyText.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { notice } from "#/ui/notice.ts";
import { titleHeading, unclippedBody } from "#/ui/sectionBand.ts";
import { SortableRows } from "#/ui/SortableRows.ts";

import { serviceTarget } from "./destinations.ts";
import { icon, mark, serviceMarks } from "./directoryIcons.ts";
import { Page, Snapshot, Submission, action, subtle } from "./directoryModel.ts";
import { referenceContext } from "./projectLabels.ts";
import { draft, serviceKind } from "./referenceDraft.ts";

import type { Project, ProjectReference, ProjectSnapshot } from "@fleetfrog/protocol/projects";

const Events = UiSchema.TaggedEnum({
  Submitted: { submission: Submission },
  Opened: { page: Page },
});

const copiedPath = notice("project-copy-path");

const Message = UiSchema.TaggedEnum({
  Ordered: { linkIds: Schema.Array(Schema.String), revision: Schema.Int },
  ChangedMenu: { change: ContextMenuChange },
  Copied: { copied: Schema.Boolean },
  RequestedCopy: { path: Schema.String },
  Opened: { page: Page },
});
type Message = typeof Message.Type;

const copyPath = Command.make("Projects/copyPath", { args: { path: Schema.String } }, ({ path }) =>
  Effect.map(copyText(path), (copied) => Message.Copied({ copied })),
);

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
  return h.div.class("min-w-0 flex-1 basis-40").children(
    href
      ? h.a
          .class(
            "font-semibold underline-offset-4 pointer-coarse:-my-2 pointer-coarse:inline-block pointer-coarse:py-2 hover:text-accent-text hover:underline",
          )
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
    h.p.class("mt-0.5 text-[0.8125rem] text-ink-muted").attr("dir", "ltr").children(id),
  );
}

const row = "flex items-center gap-3 px-4 py-3.5 max-xs:flex-wrap @lg:gap-5 @lg:px-5";
const provider = "flex w-24 shrink-0 items-center gap-2 text-[0.8125rem] text-ink-muted @lg:w-32";

const editReference = (item: ProjectReference) =>
  Message.Opened({ page: Page.Reference({ value: draft(item) }) });

function resourceActions(
  h: Html.H<Message>,
  item: ProjectReference,
  blocked: boolean,
): MenuSections<Message> {
  const { target } = item;

  return [
    [
      target._tag === "Folder"
        ? {
            kind: "action",
            label: "Copy path",
            icon: icon(h, "copy"),
            onPick: Message.RequestedCopy({ path: target.path }),
          }
        : openInNewTab(h, serviceTarget(target).href),
      {
        kind: "action",
        label: "Edit",
        icon: icon(h, "edit"),
        onPick: editReference(item),
        disabled: blocked,
      },
    ],
  ];
}

function referenceRow(
  h: Html.H<Message>,
  item: ProjectReference,
  snapshot: ProjectSnapshot,
  machines: typeof MachineIcons.success.Type,
  blocked: boolean,
  area: MenuArea<Message>,
) {
  const { target, label } = item;

  const scope = referenceContext(item);

  const edit = (identifier: string) =>
    editButton(
      h,
      [label, identifier, scope].filter(Boolean).join(" · "),
      editReference(item),
      blocked,
    );

  if (target._tag === "Folder") {
    const machine = snapshot.machines.find((m) => m.machineId === target.machineId);

    const unique =
      machine && snapshot.machines.filter((m) => m.label === machine.label).length === 1;

    const name = unique
      ? machine.label
      : (machine?.label ?? "Unknown machine") + " · " + target.machineId;

    return area(item.linkId)
      .class(row)
      .children(
        h.div
          .class(
            "flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 max-xs:basis-full @lg:gap-x-5",
          )
          .children(
            h.span
              .class(provider + " @max-lg:w-full")
              .attr("title", target.machineId)
              .children(
                MachineLabel(h, { key: item.linkId, id: target.machineId, name, machines }),
              ),
            h.div
              .class("min-w-0 flex-1")
              .children(
                h.strong.class("font-semibold").children(label),
                scope && h.span.class("ml-2 text-xs text-ink-muted").children(scope),
                h.code
                  .class("mt-0.5 block whitespace-pre-wrap text-[0.8125rem] text-ink-muted")
                  .attr("dir", "ltr")
                  .children(target.path),
              ),
          ),
        CopyIconButton(h, {
          key: `copy-${item.linkId}`,
          props: { label: "Copy path " + target.path, text: target.path },
        }),
        edit(name + " · " + target.path),
      );
  }

  const brand = serviceMarks[serviceKind(target)];
  const { id, href } = serviceTarget(target);

  return area(item.linkId)
    .class(
      "flex min-w-0 flex-1 items-center gap-3 py-3.5 pe-4 max-xs:flex-wrap max-xs:justify-between max-xs:gap-1 max-xs:pt-0 max-xs:pe-1 @lg:gap-5 @lg:pe-5",
    )
    .children(
      h.span
        .class("inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-canvas")
        .attr("title", brand.name)
        .children(mark(h, brand.path, brand.tone), h.span.class("sr-only").children(brand.name)),
      h.div
        .class(
          "flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-1.5 wrap-anywhere max-xs:order-last max-xs:basis-full",
        )
        .children(
          resource(h, label, id, href, brand.name),
          scope &&
            h.span
              .class(
                "max-w-full rounded-md bg-canvas px-2 py-1 text-xs text-ink-muted max-xs:wrap-break-word",
              )
              .children(scope),
        ),
      edit(brand.name + " · " + id),
    );
}

function directory(
  h: Html.H<Message>,
  project: Project,
  snapshot: ProjectSnapshot,
  machines: typeof MachineIcons.success.Type,
  blocked: boolean,
  area: MenuArea<Message>,
) {
  const services = project.references.filter((item) => item.target._tag !== "Folder");
  const folders = project.references.filter((item) => item.target._tag === "Folder");

  const section = (name: string, rows: ReadonlyArray<ProjectReference>, add: string, page: Page) =>
    h.section.class("@container").children(
      h.div
        .class(`${titleHeading} flex-wrap justify-between pe-1.5`)
        .children(
          h.h3
            .class("flex items-baseline gap-2 text-base font-semibold")
            .children(
              name,
              h.span
                .class("text-sm font-normal text-ink-muted tabular-nums")
                .children(String(rows.length)),
            ),
          h.button
            .class(action)
            .disabled(blocked)
            .on("click", Message.Opened({ page }))
            .children(icon(h, "plus"), add),
        ),
      rows === services && services.length > 0
        ? SortableRows(h, {
            className: unclippedBody,
            listClass: "grid auto-rows-fr grid-cols-1 divide-y divide-line",
            rowClass: "h-full max-xs:items-start max-xs:pt-2",
            dragFrom: "handle",
            scrollPage: true,
            revision: project.revision,
            disabled: blocked,
            heading: (moving) => [
              moving !== null &&
                h.p
                  .class("px-4 py-2 text-sm text-ink-muted")
                  .children(
                    "Select the handle where the service should go, or use the arrow keys and Enter.",
                  ),
            ],
            rows: services.map((item) => ({
              id: item.linkId,
              name: [item.label, referenceContext(item)].filter(Boolean).join(" · "),
              content: [referenceRow(h, item, snapshot, machines, blocked, area)],
            })),
            onOrder: (linkIds) => Message.Ordered({ linkIds, revision: project.revision }),
          })
        : rows.length
          ? h.ul
              .class(`${unclippedBody} divide-y divide-line`)
              .children(
                rows.map((item) =>
                  h.li
                    .key(item.linkId)
                    .children(referenceRow(h, item, snapshot, machines, blocked, area)),
                ),
              )
          : h.p
              .class(`${unclippedBody} px-4 py-4 text-ink-muted`)
              .children("No " + name.toLowerCase() + " added yet."),
    );

  return h.div.class("space-y-6 text-sm").children(
    section(
      "Services",
      services,
      "Add service",
      Page.Reference({ value: { ...draft(), kind: "Jira" } }),
    ),
    section("Working folders", folders, "Add folder", Page.Reference({ value: draft() })),
    h.div.class("flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-ink-muted").children(
      h.span.children("Project ID"),
      h.span.class("flex min-w-0 items-center gap-x-2").children(
        h.code.class("wrap-anywhere").children(project.projectId),
        CopyIconButton(h, {
          key: "copy-project-id",
          props: { label: "Copy project ID", text: project.projectId },
        }),
      ),
    ),
  );
}

export const ProjectResources = Html.component({
  name: "ProjectResources",
  props: Schema.Struct({
    projectId: Schema.String,
    snapshot: Schema.NullOr(Snapshot),
    blocked: Schema.Boolean,
  }),
  queries: { icons: { query: MachineIcons, args: () => ({}) } },
  model: Schema.Struct({ menu: Schema.NullOr(OpenContextMenu) }),
  reads: { toasts: { provider: ToastProvider, optional: true } },
  message: Message,
  events: Events,
}).make({
  init: () => ({ menu: null }),
  update: {
    Ordered: ($, { linkIds, revision }) =>
      $.emit(
        Events.Submitted({
          submission: Submission.Project({
            command: {
              _tag: "OrderServices",
              projectId: $.props.projectId,
              commandId: SecureRandom.uuidV4Unsafe(),
              revision,
              linkIds,
            },
          }),
        }),
      ),
    Opened: ($, { page }) => $.evolve({ menu: null }).emit(Events.Opened({ page })),
    ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
    RequestedCopy: ($, { path }) => $.run(copyPath.make({ path })),
    Copied: ($, { copied }) =>
      $.send(
        ToastProvider,
        copied
          ? copiedPath.confirmed("Copied path")
          : copiedPath.failed("Couldn't copy. Select the path and copy it yourself."),
      ),
  },
  view: (h, { menu }) => {
    const { snapshot, projectId, blocked } = h.props;
    const project = snapshot?.projects.find((p) => p.projectId === projectId);

    if (!snapshot || !project) {
      return h.div();
    }

    const target = project.references.find((item) => item.linkId === menu?.target);

    return ContextMenu(h, {
      key: "resources",
      label: target?.label || "Resource actions",
      open: target ? menu : null,
      onChange: (change) => Message.ChangedMenu({ change }),
      sections: target ? resourceActions(h, target, blocked) : [],
      view: (area) =>
        directory(h, project, snapshot, loadedValue(h.queries.icons) ?? [], blocked, area),
    });
  },
});
