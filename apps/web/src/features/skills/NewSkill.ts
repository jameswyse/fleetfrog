import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { TextField } from "#/ui/TextField.ts";
import { ItemName, skillEntryFile, SkillName } from "@fleetfrog/protocol/skills/skillSet";

import { EditOutcome, EditSkill, SkillEdit } from "./changeSkills.ts";
import { startingText } from "./startingText.ts";

const Message = UiSchema.TaggedEnum({
  Named: { name: Schema.String },
  Described: { description: Schema.String },
  Submitted: {},
  Finished: { name: SkillName, outcome: EditOutcome },
  Closed: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

const isName = Schema.is(SkillName);

export const NewSkill = Html.component({
  name: "NewSkill",
  props: Schema.Struct({ owner: Schema.String, names: Schema.Array(ItemName) }),
  model: Schema.Struct({
    name: Schema.String,
    description: Schema.String,
    nameProblem: Schema.NullOr(Schema.String),
    descriptionProblem: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({
      name: "",
      description: "",
      nameProblem: null,
      descriptionProblem: null,
      problem: null,
    }),
    update: {
      Named: ($, { name }) => $.evolve({ name, nameProblem: null, problem: null }),
      Described: ($, { description }) =>
        $.evolve({ description, descriptionProblem: null, problem: null }),
      Submitted: ($) => {
        const name = $.model.name.trim();
        const description = $.model.description.trim();
        const taken = $.props.names.some((each) => each === name);

        if (!isName(name) || taken || description === "") {
          return $.evolve({
            nameProblem: !isName(name)
              ? "Use up to 64 lowercase letters, numbers and single hyphens."
              : taken
                ? "There’s already a skill with this name."
                : null,
            descriptionProblem:
              description === "" ? "Say when agents should use this skill." : null,
          });
        }

        return $.run(
          Command.map(
            EditSkill.make({
              owner: $.props.owner,
              name,
              edit: SkillEdit.Write({
                path: skillEntryFile,
                contents: new TextEncoder().encode(startingText(name, description)),
                base: null,
              }),
            }),
            (outcome) => Message.Finished({ name, outcome }),
          ).pipe(Command.afterRefetch("5 seconds")),
        );
      },
      Finished: ($, { name, outcome }) =>
        EditOutcome.match(outcome, {
          Saved: () =>
            $.emit(Events.Closed()).run(
              Router.push(
                AppRoute,
                AppRoute.Skill({ params: { name }, search: { edit: true } }),
              ).pipe(Command.asNoop),
            ),
          Overtaken: () => $.evolve({ nameProblem: "There’s already a skill with this name." }),
          Failed: ({ message }) => $.evolve({ problem: message }),
        }),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, { name, description, nameProblem, descriptionProblem, problem }) => {
      const busy = h.isRunning(EditSkill);

      return Dialog(h, {
        key: "new-skill",
        title: "New skill",
        editor: true,
        open: true,
        onClose: Message.Closed(),
        dismissible: !busy,
        content: [
          h.form
            .attr("novalidate", "")
            .on("submit", () => (busy ? undefined : Message.Submitted()), {
              preventDefault: true,
            })
            .class("space-y-4 text-sm")
            .children(
              TextField(h, {
                label: "Name",
                name: "name",
                value: name,
                hint: "Lowercase letters, numbers and hyphens, such as release-notes.",
                error: nameProblem ?? undefined,
                element: h.input.attrs({ autocomplete: "off", autofocus: "", spellcheck: "false" }),
                onUpdate: (value) => Message.Named({ name: value }),
              }),
              TextField(h, {
                label: "Description",
                name: "description",
                value: description,
                hint: "Agents read this to decide when to load the skill.",
                error: descriptionProblem ?? undefined,
                onUpdate: (value) => Message.Described({ description: value }),
              }),
              problem !== null && h.p.attr("role", "alert").class("text-danger").children(problem),
              h.div
                .class("flex flex-wrap justify-end gap-2")
                .children(
                  Button(h, { disabled: busy, onPress: Message.Closed() }).children("Cancel"),
                  Button(h, { tone: "primary", type: "submit", disabled: busy }).children(
                    busy ? "Adding…" : "Add to draft",
                  ),
                ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide(EditSkill.layer));
