import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";

import { LiveProjects } from "../../projects/projectCommands.ts";
import { loadedPlaces, noPlaces } from "../../sessions/sessionList.ts";
import { Destination, locationField } from "./location.ts";
import { Change, Confirmation, Organize, Outcome, RestoreTarget } from "./organize.ts";
import { Folders } from "./treeQueries.ts";

const Message = UiSchema.TaggedEnum({
  Moved: { to: Destination },
  Submitted: {},
  Finished: { outcome: Outcome },
  Closed: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

export const RestoreLocation = Html.component({
  name: "RestoreLocation",
  props: Schema.Struct({ owner: Schema.String, target: RestoreTarget }),
  model: Schema.Struct({
    to: Destination,
    confirmation: Schema.NullOr(Confirmation),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
    folders: { query: Folders, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: () => ({ to: null, confirmation: null, problem: null }),
    update: {
      Moved: ($, { to }) => $.evolve({ to, confirmation: null, problem: null }),
      Submitted: ($) => {
        const { owner, target } = $.props;
        const { to, confirmation } = $.model;

        if (!to) {
          return $.model;
        }

        return $.run(
          Command.map(
            Organize.make({
              owner,
              action: Change.Apply({ steps: [{ ...target, to }] }),
              accepted: confirmation?.readers ?? [],
            }),
            (outcome) => Message.Finished({ outcome }),
          ),
        );
      },
      Finished: ($, { outcome }) =>
        Outcome.match(outcome, {
          Changed: () => $.emit(Events.Closed()),
          Failed: ({ problem }) => $.evolve({ problem, confirmation: null }),
          Confirm: (confirmation) => $.evolve({ confirmation }),
        }),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, { to, confirmation, problem }) => {
      const busy = h.isRunning(Organize);

      const projects = [...(loadedPlaces(h.queries.projects) ?? noPlaces).projects].map(
        ([id, { name }]) => ({ id, name }),
      );

      const folders = loadedValue(h.queries.folders);
      const empty = folders && !folders.some((f) => !f.archived) && !projects.length;

      return Dialog(h, {
        key: "restore",
        title: "Restore to another folder",
        open: true,
        onClose: Message.Closed(),
        dismissible: !busy,
        content: [
          h.div.class("space-y-4 text-sm").children(
            h.p.children("The original folder is no longer available."),
            empty
              ? h.p.children("Create a folder in the Library first.")
              : locationField(h, {
                  folders,
                  projects,
                  value: to,
                  root: false,
                  disabled: busy,
                  onChange: (place) => Message.Moved({ to: place }),
                }),
            confirmation && h.p.attr("role", "status").children(confirmation.message),
            problem && h.p.attr("role", "alert").class("text-danger").children(problem),
            h.div
              .class("flex justify-end gap-2")
              .children(
                Button(h, { tone: "quiet", disabled: busy, onPress: Message.Closed() }).children(
                  "Cancel",
                ),
                Button(h, { disabled: busy || !to, onPress: Message.Submitted() }).children(
                  confirmation ? "Restore and share" : "Restore",
                ),
              ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide([Folders.layer, Organize.layer, LiveProjects.layer]));
