import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";

import { LiveProjects } from "../../projects/projectCommands.ts";
import { loadedPlaces, noPlaces } from "../../sessions/sessionList.ts";
import { Destination, locationField, missingDestination } from "./location.ts";
import { Change, Confirmation, Organize, Outcome, RestoreTarget } from "./organize.ts";
import { Folders } from "./treeQueries.ts";

import type { LibraryFolders, LibraryPlace } from "@fleetfrog/protocol/library/libraryEntries";

const Message = UiSchema.TaggedEnum({
  Moved: { to: Destination },
  Submitted: {},
  Finished: { outcome: Outcome },
  Closed: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {}, Restored: {} });
const heading = Html.ref("Restore Library item", "h2");

const restoreTo = ({ _tag, id }: typeof RestoreTarget.Type, to: LibraryPlace) =>
  Change.Apply({ steps: [{ _tag, id, to }] });

function explainFolder(folders: LibraryFolders, id: string | undefined) {
  const archived = folders.find((folder) => folder.id === id && folder.archived);

  return archived
    ? `The original folder, "${archived.name}", stays archived. Restoring moves this item to the folder you choose.`
    : "The original folder is no longer available.";
}

export const RestoreLocation = Html.component({
  name: "RestoreLocation",
  props: Schema.Struct({
    owner: Schema.String,
    target: RestoreTarget,
    previous: Schema.optionalKey(Schema.Struct({ folder: Schema.String, name: Schema.String })),
  }),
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
    init: ($) => {
      const { owner, target, previous } = $.props;
      const to = previous ? { folder: previous.folder } : null;
      const dialog = $.set({ to, confirmation: null, problem: null });

      return to
        ? dialog.run(
            Command.map(
              Organize.make({
                owner,
                previewOnly: true,
                action: restoreTo(target, to),
              }),
              (outcome) => Message.Finished({ outcome }),
            ),
          )
        : dialog;
    },
    update: {
      Moved: ($, { to }) => $.evolve({ to, confirmation: null, problem: null }),
      Submitted: ($) => {
        const { owner, target } = $.props;
        const { to, confirmation } = $.model;

        if (
          !to ||
          missingDestination($.props.previous?.folder, to, loadedValue($.queries.folders))
        ) {
          return $.model;
        }

        return $.evolve({ problem: null }).run(
          Command.map(
            Organize.make({
              owner,
              action: restoreTo(target, to),
              accepted: confirmation?.readers ?? [],
            }),
            (outcome) => Message.Finished({ outcome }),
          ),
        );
      },
      Finished: ($, { outcome }) =>
        Outcome.match(outcome, {
          Changed: () => $.emit(Events.Restored()),
          Failed: ({ problem }) => $.evolve({ problem, confirmation: null }),
          Confirm: (confirmation) =>
            $.evolve({ confirmation: confirmation.readers.length ? confirmation : null }),
        }),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, { to, confirmation, problem }) => {
      const busy = h.isRunning(Organize);

      const projects = [...(loadedPlaces(h.queries.projects) ?? noPlaces).projects].map(
        ([id, { name }]) => ({ id, name }),
      );

      const folders = loadedValue(h.queries.folders);
      const { previous, target } = h.props;
      const missing = missingDestination(previous?.folder, to, folders);
      const verb = previous && target._tag === "Unarchive" ? "Unarchive" : "Restore";
      const empty = folders && !folders.some((f) => !f.archived) && !projects.length;

      return Dialog(h, {
        key: "restore",
        title: previous ? verb + " " + previous.name : "Restore to another folder",
        ...(previous && { heading }),
        open: true,
        onClose: Message.Closed(),
        dismissible: !busy,
        content: [
          h.div.class("space-y-4 text-sm").children(
            !previous &&
              folders &&
              h.p.class("wrap-anywhere").children(explainFolder(folders, target.unavailableFolder)),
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
            missing &&
              folders &&
              !empty &&
              !problem &&
              h.p
                .attr("role", "alert")
                .class("text-danger")
                .children("Choose an available folder."),
            confirmation && !missing && h.p.attr("role", "status").children(confirmation.message),
            problem && h.p.attr("role", "alert").class("text-danger").children(problem),
            h.div.class("flex justify-end gap-2").children(
              Button(h, { tone: "quiet", disabled: busy, onPress: Message.Closed() }).children(
                "Cancel",
              ),
              Button(h, {
                tone: "primary",
                focusableWhenDisabled: busy,
                disabled: busy || !to || Boolean(missing),
                onPress: Message.Submitted(),
              }).children(confirmation ? verb + " and share" : verb),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide([Folders.layer, Organize.layer, LiveProjects.layer]));
