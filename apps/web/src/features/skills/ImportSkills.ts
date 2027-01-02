import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { Checklist } from "#/ui/Checklist.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";
import { TextField } from "#/ui/TextField.ts";
import { GitRef, RepositorySkills, type FoundSkill } from "@fleetfrog/protocol/skills/skillImport";
import { ItemName } from "@fleetfrog/protocol/skills/skillSet";

import { FindOutcome, FindSkills, ImportFound, ImportOutcome } from "./importFromGithub.ts";
import { repositoryFrom } from "./repositoryAddress.ts";
import { sourceAddress, textLink } from "./skillLabels.ts";

const Message = UiSchema.TaggedEnum({
  TypedRepository: { repository: Schema.String },
  TypedRef: { ref: Schema.String },
  Asked: {},
  Answered: { outcome: FindOutcome },
  Searched: { search: Schema.String },
  Chose: { path: Schema.String, chosen: Schema.Boolean },
  WentBack: {},
  Submitted: {},
  Finished: { outcome: ImportOutcome },
  Closed: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

const isRef = Schema.is(GitRef);

const repositoryField = Html.ref("Repository to import from", "input");
const refField = Html.ref("Branch, tag or commit to import", "input");
const summary = Html.ref("Skills found", "p");

const focusRepository = HtmlCommand.focus(repositoryField, () => Component.noop);
const focusRef = HtmlCommand.focus(refField, () => Component.noop);
const focusSummary = HtmlCommand.focus(summary, () => Component.noop);

const matches = ({ name, path, description }: FoundSkill, search: string) =>
  [name, path, description ?? ""].some((text) =>
    text.toLowerCase().includes(search.trim().toLowerCase()),
  );

export const ImportSkills = Html.component({
  name: "ImportSkills",
  props: Schema.Struct({ owner: Schema.String, names: Schema.Array(ItemName) }),
  model: Schema.Struct({
    repository: Schema.String,
    ref: Schema.String,
    repositoryProblem: Schema.NullOr(Schema.String),
    refProblem: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
    found: Schema.NullOr(RepositorySkills),
    search: Schema.String,
    chosen: Schema.Array(Schema.String),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({
      repository: "",
      ref: "",
      repositoryProblem: null,
      refProblem: null,
      problem: null,
      found: null,
      search: "",
      chosen: [],
    }),
    update: {
      TypedRepository: ($, { repository }) =>
        $.evolve({ repository, repositoryProblem: null, problem: null }),
      TypedRef: ($, { ref }) => $.evolve({ ref, refProblem: null, problem: null }),
      Asked: ($) => {
        const repository = repositoryFrom($.model.repository);
        const ref = $.model.ref.trim();

        if (repository === null || (ref !== "" && !isRef(ref))) {
          return $.evolve({
            repositoryProblem:
              repository === null
                ? "Enter a GitHub repository as owner/name, or paste its address."
                : null,
            refProblem:
              ref !== "" && !isRef(ref) ? "Enter one branch, tag or commit, without spaces." : null,
          }).run(repository === null ? focusRepository : focusRef);
        }

        return $.evolve({ problem: null }).run(
          Command.map(
            FindSkills.make({ owner: $.props.owner, repository, ref: ref === "" ? null : ref }),
            (outcome) => Message.Answered({ outcome }),
          ),
        );
      },
      Answered: ($, { outcome }) =>
        FindOutcome.match(outcome, {
          Found: ({ found }) => {
            const importable = found.skills.filter(
              ({ name, problem }) =>
                problem === null && !$.props.names.some((each) => each === name),
            );

            return $.evolve({
              found,
              search: "",
              chosen: importable.length === 1 ? importable.map(({ path }) => path) : [],
            }).run(focusSummary);
          },
          Failed: ({ message }) => $.evolve({ problem: message }),
        }),
      Searched: ($, { search }) => $.evolve({ search }),
      Chose: ($, { path, chosen }) =>
        $.evolve({
          problem: null,
          chosen: (paths) => [...paths.filter((each) => each !== path), ...(chosen ? [path] : [])],
        }),
      WentBack: ($) => $.evolve({ found: null, problem: null, chosen: [] }).run(focusRepository),
      Submitted: ($) => {
        const { found, chosen } = $.model;
        const [first, ...others] = chosen;

        if (found === null || first === undefined) {
          return $;
        }

        return $.evolve({ problem: null }).run(
          Command.map(
            ImportFound.make({
              owner: $.props.owner,
              request: {
                repository: found.repository,
                ref: found.ref,
                commit: found.commit,
                paths: [first, ...others],
              },
            }),
            (outcome) => Message.Finished({ outcome }),
          ).pipe(Command.afterRefetch("5 seconds")),
        );
      },
      Finished: ($, { outcome }) =>
        ImportOutcome.match(outcome, {
          Imported: () => $.emit(Events.Closed()),
          Failed: ({ message }) => $.evolve({ problem: message }),
        }),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, model) => {
      const { repository, ref, repositoryProblem, refProblem, problem, found, search, chosen } =
        model;

      const finding = h.isRunning(FindSkills);
      const importing = h.isRunning(ImportFound);

      const alert =
        problem !== null && h.p.attr("role", "alert").class("text-danger").children(problem);

      const progress = h.p
        .attr("role", "status")
        .class("sr-only")
        .children(finding ? "Looking for skills…" : importing && "Importing…");

      const frame = (
        content: Parameters<typeof Dialog<typeof Message.Type, never>>[1]["content"],
      ) =>
        Dialog(h, {
          key: "import-skills",
          title: "Import from GitHub",
          editor: true,
          open: true,
          onClose: Message.Closed(),
          dismissible: !finding && !importing,
          content,
        });

      if (found === null) {
        return frame([
          h.form
            .key("find")
            .attr("novalidate", "")
            .on("submit", () => (finding ? undefined : Message.Asked()), { preventDefault: true })
            .class("space-y-4 text-sm")
            .children(
              TextField(h, {
                label: "Repository",
                name: "repository",
                value: repository,
                hint: "A GitHub repository, such as orchard/tools, or its address.",
                error: repositoryProblem ?? undefined,
                element: h.input
                  .ref(repositoryField)
                  .attrs({ autocomplete: "off", autofocus: "", spellcheck: "false" }),
                onUpdate: (value) => Message.TypedRepository({ repository: value }),
              }),
              TextField(h, {
                label: "Branch, tag or commit (optional)",
                name: "ref",
                value: ref,
                hint: "Leave empty to use the default branch.",
                error: refProblem ?? undefined,
                element: h.input.ref(refField).attrs({ autocomplete: "off", spellcheck: "false" }),
                onUpdate: (value) => Message.TypedRef({ ref: value }),
              }),
              alert,
              progress,
              h.div.class("flex flex-wrap justify-end gap-2").children(
                Button(h, { disabled: finding, onPress: Message.Closed() }).children("Cancel"),
                Button(h, {
                  tone: "primary",
                  type: "submit",
                  disabled: finding,
                  focusableWhenDisabled: true,
                }).children(finding ? "Looking…" : "Find skills"),
              ),
            ),
        ]);
      }

      const reasonAgainst = ({ name, problem: unusable }: FoundSkill) =>
        unusable ??
        (h.props.names.some((each) => each === name)
          ? `The set already has a skill called ${name}.`
          : null);

      const shown = found.skills.filter((skill) => matches(skill, search));

      return frame([
        h.form
          .key("choose")
          .attr("novalidate", "")
          .on("submit", () => (importing ? undefined : Message.Submitted()), {
            preventDefault: true,
          })
          .class("space-y-4 text-sm")
          .children(
            h.p
              .ref(summary)
              .attr("tabindex", "-1")
              .class("outline-none")
              .children(
                found.skills.length === 0
                  ? "No skills found in "
                  : `${plural(found.skills.length, "skill")} found in `,
                h.span.attr("dir", "ltr").class("font-medium").children(found.repository),
                " at ",
                h.a
                  .attrs({
                    href: sourceAddress({ ...found, path: "" }),
                    target: "_blank",
                    rel: "noreferrer",
                    dir: "ltr",
                  })
                  .class(textLink)
                  .children(`${found.ref} · ${found.commit.slice(0, 7)}`),
                found.skills.length === 0
                  ? ". A skill is a folder with a SKILL.md file."
                  : ". Choose the ones to copy into the draft.",
              ),
            found.skills.length > 0 &&
              Checklist(h, {
                searchLabel: "Search found skills",
                search,
                onSearch: (value) => Message.Searched({ search: value }),
                total: found.skills.length,
                emptyText: "No skills match.",
                items: shown.map((skill) => {
                  const reason = reasonAgainst(skill);

                  return {
                    key: skill.path,
                    checked: chosen.includes(skill.path),
                    disabled: reason !== null || importing,
                    onCheck: (checked) => Message.Chose({ path: skill.path, chosen: checked }),
                    content: [
                      h.span.class("min-w-0 flex-1").children(
                        h.span.class("flex min-w-0 flex-wrap items-baseline gap-x-2").children(
                          h.span.class("font-medium wrap-anywhere").children(skill.name),
                          h.span
                            .attr("dir", "ltr")
                            .class("text-xs wrap-anywhere text-ink-muted")
                            .children(skill.path === "" ? "/" : skill.path),
                        ),
                        reason === null
                          ? h.span
                              .attr("dir", "auto")
                              .class("line-clamp-2 text-[0.8125rem] text-ink-muted")
                              .children(skill.description)
                          : h.span.class("block text-[0.8125rem] text-ink-muted").children(reason),
                      ),
                      reason === null &&
                        h.span
                          .class("shrink-0 text-end text-xs text-ink-muted tabular-nums")
                          .children(
                            h.span.class("block").children(plural(skill.files, "file")),
                            h.span.class("block").children(formatBytes(skill.size)),
                          ),
                    ],
                  };
                }),
              }),
            alert,
            progress,
            h.div.class("flex flex-wrap items-center justify-end gap-2").children(
              Button(h, { disabled: importing, onPress: Message.WentBack() }).children(
                "Change repository",
              ),
              h.span.class("flex-1"),
              Button(h, { disabled: importing, onPress: Message.Closed() }).children("Cancel"),
              Button(h, {
                tone: "primary",
                type: "submit",
                disabled: importing || chosen.length === 0,
                focusableWhenDisabled: importing,
              }).children(
                importing
                  ? "Importing…"
                  : chosen.length === 0
                    ? "Import"
                    : `Import ${plural(chosen.length, "skill")}`,
              ),
            ),
          ),
      ]);
    },
  })
  .pipe(Component.provide([FindSkills.layer, ImportFound.layer]));
