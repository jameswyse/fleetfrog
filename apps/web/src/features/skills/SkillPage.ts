import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import {
  ArrowLeft,
  Ellipsis,
  FilePlus,
  FileX,
  Maximize2,
  Minimize2,
  Pencil,
  Terminal,
  Trash2,
  Undo2,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { backToList } from "#/ui/backToList.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { Select } from "#/ui/Select.ts";
import { isInstructionFile, SkillFilePath, SkillSet } from "@fleetfrog/protocol/skills/skillSet";

import { emptyPanel } from "../overview/overviewFeedback.ts";
import { AddSkillFile } from "./AddSkillFile.ts";
import { EditOutcome, EditSkill, Seen, SkillEdit } from "./changeSkills.ts";
import { confirmDialog, overtaken } from "./confirmDialog.ts";
import {
  discardQuestion,
  fileLossOf,
  Loss,
  lossOf,
  removeFileQuestion,
  removeQuestion,
  updateIn,
} from "./draftQuestions.ts";
import { fileIcon } from "./fileName.ts";
import {
  editingPlace,
  hasUpdate,
  isRemoved,
  ListedSkill,
  mainFileIn,
  mainFileOf,
  sizeOf,
} from "./listedSkills.ts";
import { isPicture, largestShownFile } from "./readSkillFile.ts";
import { ReadSkillVersion } from "./readSkillSet.ts";
import { showInvisibleInPath } from "./showInvisible.ts";
import { SkillBrowser } from "./SkillBrowser.ts";
import { SkillEditor } from "./SkillEditor.ts";
import { SkillFileView } from "./SkillFileView.ts";
import {
  card,
  editorOf,
  groupLabels,
  installedAt,
  publishLink,
  readBy,
  secondaryLink,
  sourceAddress,
  textLink,
  versionName,
} from "./skillLabels.ts";

import type { View } from "effect/ui";

import type { SkillItem } from "@fleetfrog/protocol/skills/skillSet";
import type { SkillSourceCheck } from "@fleetfrog/protocol/skills/skillUpdate";

const SkillRoute = AppRoute.subset(["Skill", "SkillEdit"]);

const placeIn = (route: typeof SkillRoute.Type) =>
  route._tag === "SkillEdit"
    ? { file: route.params["*"] || undefined, version: undefined, edit: true }
    : { ...route.search, edit: false };

const Props = Schema.Struct({
  owner: Schema.String,
  route: SkillRoute,
  set: SkillSet,
  skills: Schema.Array(ListedSkill),
});
type Props = typeof Props.Type;

const Request = Schema.Literals(["removeFile", "discard", "remove"]);
type Request = typeof Request.Type;

const Message = UiSchema.TaggedEnum({
  ChangedMenu: { open: Schema.Boolean },
  ToggledFill: {},
  Asked: { request: Request },
  Cancelled: {},
  Confirmed: {},
  Finished: { request: Request, outcome: EditOutcome },
  StartedFile: {},
  ClosedDialog: {},
  ClosedEditor: {},
  ChoseFile: { path: SkillFilePath },
  LostFile: { path: SkillFilePath },
});

const shownVersions = 6;

const moreMenu = Html.ref("SkillMore", "button");
const focusMenu = HtmlCommand.focus(moreMenu, () => Component.noop);

const shell = "mx-auto w-full max-w-5xl flex-1 space-y-3 px-4 pt-1 pb-16 sm:px-8";

const chip = "rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ";

function editedPath({ route, skills }: Pick<Props, "route" | "skills">) {
  const { name } = route.params;
  const { file = mainFileOf(name), edit } = placeIn(route);
  const skill = skills.find((each) => each.name === name);

  return edit && skill?.change?.item !== null
    ? (skill?.item.files.find(({ path }) => path === file)?.path ?? null)
    : null;
}

const fact = <M>(h: Html.H<M>, label: string, value: View.Children<M, never>[number]) =>
  h.div
    .key(label)
    .class("grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 px-4 py-2")
    .children(
      h.dt.class("text-ink-muted").children(label),
      h.dd.class("min-w-0 wrap-anywhere").children(value),
    );

const updateState = <M>(h: Html.H<M>, { failure, update, checkedAt }: SkillSourceCheck) => {
  if (failure !== null) {
    return h.span.children(`Couldn’t check. ${failure}`);
  }

  return checkedAt === null
    ? h.span.children("Not checked yet")
    : h.span.children(
        update === null ? "None · checked " : "Available · checked ",
        RelativeTime(h, { key: "checked", props: { at: checkedAt } }),
      );
};

const shownState = ({ route, skills }: Props, request: Request) => {
  const skill = skills.find((each) => each.name === route.params.name);

  if (skill === undefined) {
    return null;
  }

  const shown =
    skill.item.files.find(({ path }) => path === placeIn(route).file) ?? mainFileIn(skill.item);

  return {
    request,
    path: shown.path,
    seen: request === "discard" ? (skill.change?.item?.checksum ?? null) : skill.item.checksum,
    loss:
      request === "removeFile"
        ? fileLossOf(skill.published, skill.item, shown.path)
        : lossOf(skill.published, skill.change),
  };
};

export const SkillPage = Html.component({
  name: "SkillPage",
  props: Props,
  model: Schema.Struct({
    menu: Schema.Boolean,
    fill: Schema.Boolean,
    asking: Schema.NullOr(
      Schema.Struct({ request: Request, path: SkillFilePath, seen: Seen, loss: Loss }),
    ),
    adding: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    lost: Schema.NullOr(SkillFilePath),
  }),
  message: Message,
  queries: {
    earlier: {
      query: ReadSkillVersion,
      args: ({ props: { owner, route } }) => {
        const { version } = placeIn(route);

        return version === undefined ? undefined : { owner, version };
      },
      dropPrevious: true,
    },
  },
})
  .make({
    init: () => ({
      menu: false,
      fill: false,
      asking: null,
      adding: false,
      problem: null,
      lost: null,
    }),
    onPropsChange: (props, previous) => {
      const path = editedPath(previous);
      const isSameRoute = Equal.equals(props.route, previous.route);

      return path !== null && isSameRoute && editedPath(props) === null
        ? Message.LostFile({ path })
        : undefined;
    },
    update: {
      LostFile: ($, { path }) => $.evolve({ lost: path }),
      ChangedMenu: ($, { open }) => $.evolve({ menu: open }),
      ToggledFill: ($) => $.evolve({ fill: (fill) => !fill }),
      Asked: ($, { request }) =>
        $.evolve({ asking: shownState($.props, request), menu: false, problem: null }),
      Cancelled: ($) => $.evolve({ asking: null, problem: null }).run(focusMenu),
      Confirmed: ($) => {
        const { owner, route } = $.props;
        const { name } = route.params;

        if ($.model.asking === null) {
          return $.model;
        }

        const { request, path, seen } = $.model.asking;

        const edit =
          request === "removeFile"
            ? SkillEdit.RemoveFile({ path, seen })
            : request === "remove"
              ? SkillEdit.Remove({ seen })
              : SkillEdit.Discard({ seen });

        return $.evolve({ problem: null }).run(
          Command.map(EditSkill.make({ owner, name, edit }), (outcome) =>
            Message.Finished({ request, outcome }),
          ),
        );
      },
      Finished: ($, { request, outcome }) =>
        EditOutcome.match(outcome, {
          Overtaken: () => $.evolve({ problem: overtaken }),
          Failed: ({ message }) => $.evolve({ problem: message }),
          Saved: () => {
            const { route, skills } = $.props;
            const { name } = route.params;
            const closed = $.evolve({ asking: null, problem: null });
            const wasNew = skills.find((each) => each.name === name)?.published === null;

            return closed.run(
              Router.push(
                AppRoute,
                wasNew && request !== "removeFile"
                  ? AppRoute.Skills({})
                  : AppRoute.Skill({ params: { name } }),
              ).pipe(Command.asNoop),
            );
          },
        }),
      StartedFile: ($) => $.evolve({ adding: true, menu: false }),
      ClosedDialog: ($) => $.evolve({ adding: false }).run(focusMenu),
      ClosedEditor: ($) => {
        const { route } = $.props;
        const { file } = placeIn(route);

        return $.run(
          Router.replace(
            AppRoute,
            AppRoute.Skill({
              params: { name: route.params.name },
              search: Schema.is(SkillFilePath)(file) ? { file } : {},
            }),
          ).pipe(Command.asNoop),
        );
      },
      ChoseFile: ($, { path }) => {
        const { route } = $.props;

        return route._tag === "Skill"
          ? $.run(Router.patchSearch(AppRoute, route, { file: path }).pipe(Command.asNoop))
          : $.model;
      },
    },
    view: (h, { menu, fill, asking, adding, problem, lost }) => {
      const { owner, route, set, skills } = h.props;
      const { name } = route.params;
      const { file: wanted, version, edit } = placeIn(route);
      const skill = skills.find((each) => each.name === name) ?? null;
      const isDoc = isInstructionFile(name);
      const busy = h.isRunning(EditSkill);

      const back = h.a
        .attr("href", AppRoute.Skills.href())
        .onMount(backToList())
        .class("inline-flex min-h-9 items-center gap-1.5 text-sm text-ink-muted hover:text-ink")
        .children(Icon(h, ArrowLeft, "size-4 rtl:-scale-x-100"), "Skills");

      const alone = (
        title: string,
        detail: string,
        action: View.Children<typeof Message.Type, never>[number],
      ) =>
        h.div
          .class(shell, clearsAppHeader)
          .children(
            back,
            h.div
              .class(emptyPanel)
              .children(
                h.h1.class("font-medium text-ink").children(title),
                h.p.children(detail),
                action,
              ),
          );

      const latest = h.a
        .attr("href", AppRoute.Skill.href({ params: { name } }))
        .class(secondaryLink)
        .children("Open the latest");

      const browse = h.a
        .attr("href", AppRoute.Skills.href())
        .class(secondaryLink)
        .children("Browse set");

      const editor = (path: string, file: SkillItem["files"][number] | null) =>
        SkillEditor(h, {
          key: `edit:${name}:${path}`,
          props: { owner, name, path, file, removed: skill !== null && isRemoved(skill) },
          onEmit: () => Message.ClosedEditor(),
        });

      const alongEditor = (path: string, title: string, detail: string | false) =>
        h.div.class("flex-1", clearsAppHeader).children(
          h.div
            .key("page")
            .class(shell)
            .children(
              back,
              h.h1.class("text-lg font-semibold").children(title),
              detail && h.p.class("text-sm text-ink-muted").children(detail),
              editor(path, null),
            ),
        );

      const asked = wanted ?? mainFileOf(name);

      if (edit && lost !== null && lost === asked && editedPath(h.props) === null) {
        return alongEditor(lost, name, false);
      }

      if (skill === null && version === undefined) {
        return isDoc && edit
          ? alongEditor(
              name,
              `Add ${name}`,
              `${readBy(name)} read it on every machine, at ${installedAt(name)}.`,
            )
          : alone(
              isDoc ? `${name} isn’t in the set` : `There’s no skill called ${name}`,
              isDoc
                ? "Add it to the draft to give every machine the same instructions."
                : "It may have been removed, or discarded from the draft.",
              isDoc
                ? h.a
                    .attr("href", AppRoute.SkillEdit.href(editingPlace(name)))
                    .class(secondaryLink)
                    .children(`Add ${name}`)
                : browse,
            );
      }

      const old = version === undefined ? null : loadedValue(h.queries.earlier);

      if (version !== undefined && old === null && !AsyncResult.isSuccess(h.queries.earlier)) {
        return AsyncResult.isFailure(h.queries.earlier)
          ? alone(
              "Couldn’t load this version",
              "Check your connection, then open it again.",
              latest,
            )
          : h.div
              .class(shell, clearsAppHeader)
              .children(back, paneLoadingMark(h, "Hub", "min-h-60"));
      }

      const item =
        version === undefined
          ? (skill?.item ?? null)
          : (old?.items.find((each) => each.name === name) ?? null);

      if (item === null) {
        return alone(
          `${name} isn’t in version ${version}`,
          "It was added later, or it had been removed by then.",
          skill ? latest : browse,
        );
      }

      const isLatest = version === undefined && skill !== null;
      const removed = skill !== null && isRemoved(skill);
      const canChange = isLatest && !removed;
      const main = mainFileOf(name);

      const found =
        wanted === undefined ? mainFileIn(item) : item.files.find(({ path }) => path === wanted);

      if (found === undefined) {
        return alone(
          `${name} has no file called ${wanted ?? main}`,
          version === undefined
            ? "It may have been removed, or discarded from the draft."
            : `It wasn’t in version ${version}.`,
          h.a
            .attr(
              "href",
              AppRoute.Skill.href({
                params: { name },
                search: version === undefined ? {} : { version },
              }),
            )
            .class(secondaryLink)
            .children(`Open ${name}`),
        );
      }

      const file = found;

      const isEditing = canChange && edit;
      const showsBrowser = !fill && version === undefined && !isEditing;
      const change = isLatest ? skill.change : null;
      const group = skill ? groupLabels[skill.group].label : "Removed from the set";

      const state = () => {
        if (version !== undefined) {
          return `Version ${version}`;
        }

        if (removed) {
          return "Removed in the draft";
        }

        if (change) {
          return `Draft by ${editorOf(change)}`;
        }

        return skill?.lastVersion
          ? `Published in ${versionName(skill.lastVersion.number)}`
          : "Published";
      };

      const versions = set.versions.filter(({ changed }) => changed.includes(name));

      const question = ({ request, path, loss }: NonNullable<typeof asking>) =>
        ({
          removeFile: () => removeFileQuestion(name, path, loss),
          discard: () =>
            discardQuestion(name, loss, updateIn(skill?.published ?? null, skill?.change ?? null)),
          remove: () => removeQuestion(name, loss),
        })[request]();

      const actions = isLatest && [
        change &&
          h.a
            .key("draft")
            .attr("href", AppRoute.SkillsDraft.href())
            .class(secondaryLink)
            .children("View draft"),
        publishLink(h, set.draft.length),
        Menu(h, {
          key: "more",
          label: `More for ${name}`,
          open: menu,
          triggerRef: moreMenu,
          onOpenChange: (open) => Message.ChangedMenu({ open }),
          triggerClass:
            "inline-flex size-9 items-center justify-center rounded-md border border-line bg-surface hover:bg-surface-raised max-md:size-11",
          trigger: [Icon(h, Ellipsis)],
          content: [
            !isDoc && !removed && MenuItem(h, FilePlus, "Add file…", Message.StartedFile()),
            !isDoc &&
              !removed &&
              file.path !== main &&
              MenuItem(h, FileX, "Remove this file…", Message.Asked({ request: "removeFile" })),
            change &&
              MenuItem(h, Undo2, "Discard draft changes…", Message.Asked({ request: "discard" })),
            !removed &&
              MenuItem(h, Trash2, "Remove from the set…", Message.Asked({ request: "remove" })),
          ],
        }),
      ];

      const fileCard = card(h)
        .key("file")
        .attr("aria-label", showInvisibleInPath(file.path))
        .children(
          h.div
            .class(
              "flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line p-2 ps-4",
            )
            .children(
              Icon(h, fileIcon(file.path), "text-ink-muted"),
              h.h2
                .attrs({ dir: "ltr", title: showInvisibleInPath(file.path) })
                .class("min-w-24 flex-1 truncate font-medium")
                .children(showInvisibleInPath(file.path)),
              file.executable &&
                h.span
                  .class(chip + "inline-flex items-center gap-1 bg-warning/15 text-warning-text")
                  .children(Icon(h, Terminal, "size-3"), "Executable"),
              h.span
                .class("text-[0.8125rem] text-ink-muted tabular-nums")
                .children(formatBytes(file.size)),
              item.files.length > 1 &&
                Select(h, {
                  className: showsBrowser ? "w-full md:hidden" : "w-full md:w-72",
                  element: h.select
                    .attr("aria-label", "File")
                    .value(file.path)
                    .on("change", ({ value }) =>
                      Schema.is(SkillFilePath)(value)
                        ? Message.ChoseFile({ path: value })
                        : undefined,
                    ),
                  children: item.files.map(({ path }) =>
                    h.option.key(path).attr("value", path).children(showInvisibleInPath(path)),
                  ),
                }),
              h.div.class("ms-auto flex gap-2").children(
                canChange &&
                  file.size <= largestShownFile &&
                  !isPicture(file.path) &&
                  h.a
                    .key("edit")
                    .attr("href", AppRoute.SkillEdit.href(editingPlace(name, file.path)))
                    .class(secondaryLink)
                    .children(Icon(h, Pencil), "Edit"),
                h.button
                  .key("fill")
                  .attrs({ type: "button", "aria-pressed": fill ? "true" : "false" })
                  .on("click", Message.ToggledFill())
                  .class(secondaryLink, "max-md:hidden")
                  .children(
                    Icon(h, fill ? Minimize2 : Maximize2),
                    h.span.class("max-lg:sr-only").children("Wide view"),
                  ),
              ),
            ),
          SkillFileView(h, { key: `view:${file.checksum}:${file.path}`, props: { owner, file } }),
        );

      const details = card(h)
        .key("details")
        .attr("aria-label", "Details")
        .children(
          h.h2.class("section-heading px-4 py-2.5 text-sm font-semibold").children("Details"),
          h.dl.class("divide-y divide-line border-t border-line").children(
            fact(h, "Installed at", h.span.attr("dir", "ltr").children(installedAt(name))),
            isDoc && fact(h, "Read by", readBy(name)),
            skill?.loads !== null &&
              skill?.loads !== undefined &&
              fact(h, "Loads", `${skill.loads.toLocaleString()} in 30 days`),
            fact(h, "Size", `${formatBytes(sizeOf(item))} in ${plural(item.files.length, "file")}`),
            ...(item.source
              ? [
                  fact(h, "Source", h.span.attr("dir", "ltr").children(item.source.repository)),
                  fact(h, "Path", h.span.attr("dir", "ltr").children(item.source.path || "/")),
                  fact(
                    h,
                    "Revision",
                    h.a
                      .attrs({
                        href: sourceAddress(item.source),
                        target: "_blank",
                        rel: "noreferrer",
                        dir: "ltr",
                      })
                      .class(textLink)
                      .children(`${item.source.ref} · ${item.source.commit.slice(0, 7)}`),
                  ),
                  isLatest && skill.check && fact(h, "Updates", updateState(h, skill.check)),
                ]
              : []),
          ),
        );

      const history = card(h)
        .key("versions")
        .attr("aria-label", "Versions")
        .children(
          h.h2.class("section-heading px-4 py-2.5 text-sm font-semibold").children("Versions"),
          versions.length === 0
            ? h.p
                .class("border-t border-line px-4 py-3 text-ink-muted")
                .children("Not published yet.")
            : h.ul.class("border-t border-line").children(
                versions.slice(0, shownVersions).map(({ number, publishedAt }) =>
                  h.li
                    .key(String(number))
                    .class("border-b border-line last:border-b-0")
                    .children(
                      h.a
                        .attrs({
                          href: AppRoute.Skill.href({
                            params: { name },
                            search: { version: number },
                          }),
                          "aria-current": version === number ? "true" : undefined,
                        })
                        .class(
                          "flex min-h-10 items-center gap-3 px-4 hover:bg-surface-raised focus-visible:-outline-offset-2 aria-[current]:bg-accent-soft",
                        )
                        .children(
                          h.span.class("font-medium tabular-nums").children(versionName(number)),
                          h.span
                            .class("ms-auto text-[0.8125rem] text-ink-muted")
                            .children(
                              RelativeTime(h, { key: String(number), props: { at: publishedAt } }),
                            ),
                        ),
                    ),
                ),
              ),
          versions.length > shownVersions &&
            h.p
              .class("border-t border-line px-4 py-2.5")
              .children(
                h.a
                  .attr("href", AppRoute.SkillsVersions.href())
                  .class(textLink)
                  .children(`All ${versions.length} versions`),
              ),
        );

      return h.div
        .class(
          "flex-1",
          clearsAppHeader,
          showsBrowser && "md:grid md:grid-cols-[18rem_minmax(0,1fr)]",
        )
        .children(
          showsBrowser &&
            h.div
              .key("browser")
              .class(
                "sticky top-(--app-header-height) self-start border-e border-line max-md:hidden",
              )
              .children(SkillBrowser(h, { props: { skills, name, file: file.path } })),
          h.div
            .key("page")
            .class(fill || isEditing ? "space-y-3 px-4 pt-1 pb-16 sm:px-8" : shell)
            .children(
              back,
              h.div
                .key("heading")
                .class("flex flex-wrap items-center gap-x-4 gap-y-2")
                .children(
                  h.div
                    .class("min-w-40 flex-1")
                    .children(
                      h.h1
                        .attrs({ tabindex: "-1", autofocus: "", dir: "ltr" })
                        .class("text-lg font-semibold wrap-anywhere")
                        .children(name),
                      h.p.class("text-sm text-ink-muted").children(`${group} · ${state()}`),
                    ),
                  actions,
                ),
              version !== undefined &&
                card(h)
                  .key("old")
                  .attr("role", "status")
                  .class("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3")
                  .children(
                    h.p
                      .class("min-w-48 flex-1")
                      .children(`You’re reading ${name} as it was in version ${version}.`),
                    h.a
                      .attr("href", AppRoute.SkillsVersion.href({ params: { version } }))
                      .class(textLink)
                      .children(`What changed in ${versionName(version)}`),
                    skill && latest,
                  ),
              removed &&
                version === undefined &&
                card(h)
                  .key("removed")
                  .attr("role", "status")
                  .class("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3")
                  .children(
                    h.p
                      .class("min-w-48 flex-1")
                      .children(
                        "This is removed in the draft. Machines keep the published copy below until you publish.",
                      ),
                    Button(h, { onPress: Message.Asked({ request: "discard" }) }).children(
                      "Keep it in the set",
                    ),
                  ),
              isLatest &&
                hasUpdate(skill) &&
                !isEditing &&
                card(h)
                  .key("update")
                  .attr("role", "status")
                  .class("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3")
                  .children(
                    h.p
                      .class("min-w-48 flex-1")
                      .children(
                        "There’s a newer copy in ",
                        h.span.attr("dir", "ltr").children(skill.item.source?.repository),
                        ". Nothing changes until you add it to the draft.",
                      ),
                    h.a
                      .attr("href", AppRoute.SkillUpdate.href({ params: { name } }))
                      .class(secondaryLink)
                      .children("Review update"),
                  ),
              isEditing
                ? editor(file.path, file)
                : h.div
                    .key("body")
                    .class(
                      "grid gap-3",
                      !fill && "lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start",
                    )
                    .children(
                      fileCard,
                      h.div.key("side").class("space-y-3").children(details, history),
                    ),
              adding &&
                skill !== null &&
                !isInstructionFile(name) &&
                AddSkillFile(h, {
                  key: "add-file",
                  props: { owner, name, item: skill.item },
                  onEmit: () => Message.ClosedDialog(),
                }),
              asking !== null &&
                confirmDialog(h, {
                  key: asking.request,
                  ...question(asking),
                  problem,
                  busy,
                  onCancel: Message.Cancelled(),
                  onConfirm: Message.Confirmed(),
                }),
            ),
        );
    },
  })
  .pipe(Component.provide([ReadSkillVersion.layer, EditSkill.layer]));
