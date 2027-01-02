import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronDown,
  FileText,
  Folder,
  FolderDown,
  Plus,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { focusNewRows } from "#/ui/focusNewRows.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { Select } from "#/ui/Select.ts";
import { defaultSkillsView, SkillsView } from "@fleetfrog/protocol/domain/preferences";
import { instructionFiles } from "@fleetfrog/protocol/skills/skillSet";

import { FilterBar } from "../overview/filters/FilterBar.ts";
import { singleFilter } from "../overview/filters/pageFilters.ts";
import { RowHeightButtons } from "../overview/LayoutButtons.ts";
import { emptyPanel } from "../overview/overviewFeedback.ts";
import { addButtonClass } from "../overview/overviewMenus.ts";
import { focusToolbarSearch, toolbarSearch } from "../overview/overviewSearch.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { ImportSkills } from "./ImportSkills.ts";
import {
  editingPlace,
  groupSkills,
  hasUpdate,
  isRemoved,
  ListedSkill,
  matchesSearch,
  passesFilter,
} from "./listedSkills.ts";
import { NewSkill } from "./NewSkill.ts";
import { SkillFilter, SkillGroup, SkillSort } from "./skillFilters.ts";
import {
  editorOf,
  groupLabels,
  publishLink,
  readBy,
  secondaryLink,
  skillStatus,
  versionName,
} from "./skillLabels.ts";
import { CheckOutcome, CheckSources } from "./skillUpdates.ts";

const SkillsRoute = AppRoute.subset(["Skills"]);

const addMenu = Html.ref("SkillsAdd", "button");

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  Filtered: { show: Schema.optional(SkillFilter) },
  Sorted: { sort: Schema.optional(SkillSort) },
  Cleared: {},
  ShowedAll: { group: SkillGroup, all: Schema.Boolean },
  Folded: { group: SkillGroup },
  ChangedView: { view: SkillsView },
  SavedView: { state: SaveState },
  ChangedMenu: { open: Schema.Boolean },
  StartedSkill: {},
  StartedImport: {},
  ClosedDialog: {},
  AskedToCheck: {},
  Checked: { outcome: CheckOutcome },
});
type Message = typeof Message.Type;

const shownFirst = 4;

const filterLabels = {
  yours: "Yours",
  imported: "Imported",
  updates: "Updates",
  unused: "Unused",
  draft: "Draft",
} satisfies Record<SkillFilter, string>;

const sortLabels = {
  most: "Most loads",
  fewest: "Fewest loads",
  name: "Name",
  source: "Source",
} satisfies Record<"most" | SkillSort, string>;

const columns =
  "grid items-center gap-x-4 px-4 grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(11rem,1.3fr)_minmax(0,1fr)_9rem_6rem] lg:grid-cols-[minmax(12rem,1.2fr)_minmax(0,1.8fr)_minmax(8rem,1fr)_4.5rem_9.5rem_6rem]";

const wide = "max-lg:hidden";

const addLabel = (name: string) => `Add ${name}`;

const editorHref = (name: (typeof instructionFiles)[number]) =>
  AppRoute.SkillEdit.href(editingPlace(name));

export const SkillsSet = Html.component({
  name: "SkillsSet",
  props: Schema.Struct({
    owner: Schema.String,
    route: SkillsRoute,
    skills: Schema.Array(ListedSkill),
  }),
  model: Schema.Struct({
    folded: Schema.Array(SkillGroup),
    menu: Schema.Boolean,
    adding: Schema.NullOr(Schema.Literals(["new", "import"])),
    checkProblem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: { preferences: { query: CurrentPreferences, args: () => ({}) } },
})
  .make({
    init: () => ({ folded: [], menu: false, adding: null, checkProblem: null }),
    update: {
      Searched: ($, { search }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { q: search || undefined }).pipe(
            Command.asNoop,
          ),
        ),
      Filtered: ($, { show }) =>
        $.evolve({ folded: [] }).run(
          Router.patchSearch(AppRoute, $.props.route, { show }).pipe(Command.asNoop),
        ),
      Sorted: ($, { sort }) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, { sort }).pipe(Command.asNoop)),
      Cleared: ($) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { q: undefined, show: undefined }).pipe(
            Command.asNoop,
          ),
          focusToolbarSearch,
        ),
      ShowedAll: ($, { group, all }) => {
        const others = ($.props.route.search.all ?? []).filter((each) => each !== group);
        const next = all ? [...others, group] : others;

        return $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            all: next.length > 0 ? next : undefined,
          }).pipe(Command.asNoop),
        );
      },
      Folded: ($, { group }) =>
        $.evolve({
          folded: (folded) =>
            folded.includes(group) ? folded.filter((each) => each !== group) : [...folded, group],
        }),
      ChangedView: ($, { view }) =>
        $.run(
          Command.map(saveView($.queries.preferences, "skills", view), (state) =>
            Message.SavedView({ state }),
          ),
        ),
      SavedView: ($, { state }) => $.send(ToastProvider, viewSaveNotice("skills", state)),
      ChangedMenu: ($, { open }) => $.evolve({ menu: open }),
      StartedSkill: ($) => $.evolve({ adding: "new", menu: false }),
      StartedImport: ($) => $.evolve({ adding: "import", menu: false }),
      ClosedDialog: ($) =>
        $.evolve({ adding: null }).run(HtmlCommand.focus(addMenu, () => Component.noop)),
      AskedToCheck: ($) =>
        $.evolve({ checkProblem: null }).run(
          Command.map(CheckSources.make({ owner: $.props.owner }), (outcome) =>
            Message.Checked({ outcome }),
          ),
        ),
      Checked: ($, { outcome }) =>
        $.evolve({ checkProblem: outcome._tag === "Failed" ? outcome.message : null }),
    },
    view: (h, { folded, menu, adding, checkProblem }) => {
      const { owner, route, skills } = h.props;
      const { q = "", show, sort, all: showsAll = [] } = route.search;
      const { preferences } = h.queries;

      const view = AsyncResult.isSuccess(preferences)
        ? preferences.value.skills
        : defaultSkillsView;

      const missing = instructionFiles.filter((file) => !skills.some(({ name }) => name === file));
      const names = skills.map(({ name }) => name);

      const dialog = [
        adding === "new" &&
          NewSkill(h, {
            key: "new",
            props: { owner, names },
            onEmit: () => Message.ClosedDialog(),
          }),
        adding === "import" &&
          ImportSkills(h, {
            key: "import",
            props: { owner, names },
            onEmit: () => Message.ClosedDialog(),
          }),
      ];

      if (skills.length === 0) {
        return h.div
          .class("flex flex-col items-center gap-4 px-4 py-20 text-center text-sm")
          .children(
            Icon(h, BookOpen, "size-9 text-ink-muted"),
            h.h2.class("text-base font-semibold").children("No skills or instructions yet"),
            h.p
              .class("max-w-md text-ink-muted")
              .children(
                "Add a skill, or the global instructions your coding agents read. They stay in a draft until you publish, and only machines you allow install them.",
              ),
            h.div.class("flex flex-wrap justify-center gap-2").children(
              Button(h, { tone: "primary", onPress: Message.StartedSkill() }).children(
                Icon(h, Plus),
                "New skill",
              ),
              Button(h, { onPress: Message.StartedImport() }).children(
                Icon(h, FolderDown),
                "Import from GitHub",
              ),
              missing.map((name) =>
                h.a
                  .key(name)
                  .attr("href", editorHref(name))
                  .class(secondaryLink)
                  .children(addLabel(name)),
              ),
            ),
            dialog,
          );
      }

      const found = skills.filter((skill) => matchesSearch(skill, q));

      const count = (filter?: SkillFilter) =>
        found.filter((skill) => passesFilter(skill, filter)).length;

      const shown = found.filter((skill) => passesFilter(skill, show));
      const narrowed = q.trim() !== "" || show !== undefined;
      const mostLoads = Math.max(1, ...skills.map(({ loads }) => loads ?? 0));
      const loadsKnown = skills.some(({ loads }) => loads !== null);

      const offered = SkillFilter.literals.filter((filter) =>
        filter === "updates"
          ? show === "updates" || skills.some(hasUpdate)
          : filter !== "unused" || loadsKnown,
      );

      const checks = skills.flatMap(({ check }) => (check ? [check.checkedAt] : []));
      const unchecked = skills.filter(({ check }) => (check?.failure ?? null) !== null).length;
      const checking = h.isRunning(CheckSources);

      const oldestCheck = checks.reduce<(typeof checks)[number] | undefined>(
        (oldest, at) =>
          oldest === undefined ||
          at === null ||
          (oldest !== null && DateTime.isLessThan(at, oldest))
            ? at
            : oldest,
        undefined,
      );

      const lastCheck = () => {
        if (oldestCheck === undefined) {
          return null;
        }

        return oldestCheck === null
          ? "Not checked for updates yet"
          : [
              "Checked for updates ",
              RelativeTime(h, { key: "checked", props: { at: oldestCheck } }),
              unchecked > 0 && ` · couldn’t check ${plural(unchecked, "skill")}`,
            ];
      };

      const updateChecks = h.div
        .key("checks")
        .class(
          "flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-4 py-1 text-[0.8125rem] text-ink-muted max-md:min-h-11",
        )
        .children(
          h.p
            .attr("role", "status")
            .class("min-w-0 flex-1")
            .children(checking ? "Checking for updates…" : lastCheck()),
          checkProblem !== null &&
            h.p.attr("role", "alert").class("text-danger").children(checkProblem),
          Button(h, {
            tone: "quiet",
            size: "compact",
            disabled: checking,
            focusableWhenDisabled: true,
            onPress: Message.AskedToCheck(),
          }).children("Check now"),
        );

      const lastEdit = ({ name, change, lastVersion }: ListedSkill) =>
        change
          ? [
              editorOf(change).replace(/^you$/u, "You"),
              " · ",
              RelativeTime(h, { key: `edit-${name}`, props: { at: change.editedAt } }),
            ]
          : lastVersion && [
              versionName(lastVersion.number),
              " · ",
              RelativeTime(h, { key: `edit-${name}`, props: { at: lastVersion.publishedAt } }),
            ];

      const loadsCell = ({ loads }: ListedSkill) =>
        loads === null
          ? h.span.class("text-ink-muted").children("Unknown")
          : [
              h.span
                .class("w-9 shrink-0 text-end font-semibold tabular-nums")
                .children(loads.toLocaleString()),
              h.span.class("sr-only").children(loads === 1 ? "load" : "loads"),
              h.span
                .attr("aria-hidden", "true")
                .class("h-1.5 w-20 overflow-hidden rounded-sm bg-fill-hover max-lg:hidden")
                .children(
                  h.span
                    .class("block h-full rounded-sm bg-[var(--group-color)]")
                    .style({ width: `${(loads / mostLoads) * 100}%` }),
                ),
            ];

      const row = (skill: ListedSkill) => {
        const { name, group, item } = skill;
        const isDoc = group === "instructions";

        return h.li
          .key(name)
          .class(
            columns,
            "relative",
            view.compact ? "min-h-10 py-1" : "min-h-13 py-2",
            rowHighlight,
          )
          .children(
            h.span.class("flex min-w-0 items-center gap-2.5").children(
              Icon(h, isDoc ? FileText : Folder, "group-mark"),
              h.span.class("min-w-0").children(
                h.a
                  .attrs({ href: AppRoute.Skill.href({ params: { name } }), title: name })
                  .class(
                    "block truncate font-semibold after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent",
                    isRemoved(skill) && "line-through",
                  )
                  .children(name),
                h.span
                  .attr("dir", "auto")
                  .class("block truncate text-[0.8125rem] text-ink-muted md:hidden")
                  .children(
                    isDoc || skill.loads === null ? null : `${plural(skill.loads, "load")} · `,
                    isDoc ? readBy(name) : item.description,
                  ),
              ),
            ),
            h.span
              .attrs({ dir: "auto", title: item.description ?? undefined })
              .class("truncate text-ink-muted max-md:hidden")
              .children(isDoc ? "Global instructions" : item.description),
            h.span
              .class("truncate text-[0.8125rem] text-ink-muted", wide)
              .children(isDoc ? readBy(name) : (item.source?.repository ?? lastEdit(skill))),
            h.span
              .class("text-ink-muted tabular-nums", wide)
              .children(isDoc ? formatBytes(item.files[0].size) : String(item.files.length)),
            h.span
              .class("flex min-w-0 items-center gap-2.5 text-[0.8125rem] max-md:hidden")
              .children(
                isDoc
                  ? h.span.class("truncate text-ink-muted").children(lastEdit(skill))
                  : loadsCell(skill),
              ),
            h.span.class("text-[0.8125rem]").children(skillStatus(h, skill)),
          );
      };

      const sortByLoads = h.button
        .attrs({ type: "button", title: "Sort by loads in the last 30 days" })
        .on("click", Message.Sorted({ sort: sort === undefined ? "fewest" : undefined }))
        .class("flex min-h-8 items-center gap-1 text-start hover:text-ink max-md:hidden")
        .children(
          "Loads · 30 days",
          sort === undefined && Icon(h, ArrowDown, "size-3.5"),
          sort === "fewest" && Icon(h, ArrowUp, "size-3.5"),
        );

      const section = ({ group, items }: ReturnType<typeof groupSkills>[number]) => {
        const { label, color, icon } = groupLabels[group];
        const isFolded = folded.includes(group);
        const isLong = items.length > shownFirst + 1 && !narrowed;
        const isWhole = !isLong || showsAll.includes(group);
        const isDoc = group === "instructions";

        return h.section
          .key(group)
          .attrs({ "aria-label": label, "data-color": color })
          .class("overflow-hidden rounded-xl border border-line bg-surface text-sm")
          .children(
            h.div
              .class(columns, "min-h-10.5 section-heading text-[0.8125rem] font-semibold")
              .children(
                h.h2.class("min-w-0").children(
                  h.button
                    .attrs({ type: "button", "aria-expanded": isFolded ? "false" : "true" })
                    .on("click", Message.Folded({ group }))
                    .class(
                      "flex min-h-9 max-w-full items-center gap-2 text-start text-sm text-ink hover:text-accent-text",
                    )
                    .children(
                      Icon(h, ChevronDown, isFolded ? "-rotate-90 rtl:rotate-90" : ""),
                      Icon(h, icon, "group-mark"),
                      h.span.class("truncate").children(label),
                      h.span
                        .class("font-normal text-ink-muted tabular-nums")
                        .children(String(items.length)),
                    ),
                ),
                h.span.class("max-md:hidden").children(isDoc ? "Scope" : "Description"),
                h.span
                  .class(wide)
                  .children(isDoc ? "Read by" : group === "yours" ? "Last edit" : "Source"),
                h.span.class(wide).children(isDoc ? "Size" : "Files"),
                isDoc ? h.span.class("max-md:hidden").children("Last edit") : sortByLoads,
                h.span.class("max-md:sr-only").children("Status"),
              ),
            !isFolded &&
              h.ul
                .onMount(focusNewRows({ rows: ":scope > li a" }))
                .class("divide-y divide-line")
                .children((isWhole ? items : items.slice(0, shownFirst)).map(row)),
            !isFolded && group === "imported" && checks.length > 0 && updateChecks,
            !isFolded &&
              isLong &&
              h.button
                .attrs({
                  type: "button",
                  "aria-expanded": isWhole ? "true" : "false",
                  "aria-label": `${isWhole ? "Show fewer" : `Show all ${items.length}`} ${label.toLowerCase()}`,
                })
                .on("click", Message.ShowedAll({ group, all: !isWhole }))
                .class(
                  "flex min-h-10 w-full items-center justify-center gap-2 border-t border-line text-[0.8125rem] font-medium text-ink-muted hover:bg-row-hover hover:text-ink focus-visible:-outline-offset-2 max-md:min-h-11",
                )
                .children(
                  isWhole ? "Show fewer" : `Show all ${items.length}`,
                  Icon(h, ChevronDown, isWhole ? "rotate-180" : ""),
                ),
          );
      };

      const sections = groupSkills(shown, sort);

      return h.div.class("space-y-4").children(
        FilterBar(h, {
          key: "filters",
          shown: true,
          status: {
            text: plural(shown.length, "item"),
            hint: null,
            note: null,
            searching: false,
          },
          filters: [
            singleFilter({
              id: "skills",
              options: offered.map((value) => ({
                value,
                label: filterLabels[value],
                count: count(value),
              })),
              active: show,
              label: (value) => filterLabels[value],
              shortcuts: { allCount: count() },
              onChange: (next) => Message.Filtered({ show: next }),
            }),
          ],
          onClear: Message.Filtered({ show: undefined }),
          search: toolbarSearch(h, {
            shown: true,
            label: "Search skills and instructions",
            value: q,
            onSearch: (search) => Message.Searched({ search }),
            onClear: Message.Searched({ search: "" }),
          }),
          actions: [
            Select(h, {
              tone: "soft",
              className: "w-36 max-md:hidden",
              element: h.select
                .attr("aria-label", "Sort skills by")
                .value(sort ?? "most")
                .on("change", ({ value }) =>
                  Message.Sorted({ sort: SkillSort.literals.find((each) => each === value) }),
                ),
              children: (["most", ...SkillSort.literals] as const).map((value) =>
                h.option.key(value).attr("value", value).children(sortLabels[value]),
              ),
            }),
            RowHeightButtons(h, view, (next) => Message.ChangedView({ view: next })),
            Menu(h, {
              key: "add",
              label: "Add to the draft",
              open: menu,
              triggerRef: addMenu,
              onOpenChange: (open) => Message.ChangedMenu({ open }),
              triggerClass: addButtonClass.replace(
                "bg-accent px-3 text-sm font-medium whitespace-nowrap text-accent-ink hover:bg-accent-hover",
                "border border-line bg-surface px-3 text-sm font-medium whitespace-nowrap hover:bg-surface-raised",
              ),
              trigger: [Icon(h, Plus), h.span.class("max-md:sr-only").children("Add")],
              content: [
                MenuItem(h, Folder, "New skill", Message.StartedSkill()),
                MenuItem(h, FolderDown, "Import from GitHub", Message.StartedImport()),
                ...missing.map((name) =>
                  h.a
                    .key(name)
                    .attr("href", editorHref(name))
                    .class(menuItemClass)
                    .children(
                      Icon(h, FileText, "text-ink-muted"),
                      h.span.class("truncate").children(name),
                    ),
                ),
              ],
            }),
            publishLink(h, skills.filter(({ change }) => change !== null).length),
          ],
        }),
        sections.length === 0
          ? h.div
              .class(emptyPanel)
              .children(
                h.p.class("font-medium text-ink").children("No matches"),
                h.p.children(
                  q.trim() === ""
                    ? "No skills match this filter."
                    : `Nothing matched “${q.trim()}”.`,
                ),
                Button(h, { onPress: Message.Cleared() }).children("Clear filters"),
              )
          : sections.map(section),
        dialog,
      );
    },
  })
  .pipe(Component.provide([SavePreference.layer, CheckSources.layer]));
