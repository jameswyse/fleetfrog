import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { History } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { FilePath, SessionId, type EditedFiles } from "@fleetfrog/protocol/domain/history";

import { numbered } from "./eventPlace.ts";
import { describeFailure, failureOf } from "./sessionFailure.ts";
import { ReadEditedFiles, refreshEditedFiles } from "./sessionQueries.ts";

const Message = UiSchema.TaggedEnum({ Closed: {}, Retried: {} });
type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({ Closed: {} });

const isFilePath = Schema.is(FilePath);

type EditedFile = EditedFiles["files"][number];

function shownPath({ path, inside }: EditedFile, files: EditedFiles["files"]) {
  return inside === null || files.some((file) => file.inside === inside && file.path !== path)
    ? path
    : inside;
}

function fileRow(h: Html.H<Message>, file: EditedFile, shown: string) {
  const { path, added, removed, last } = file;

  return h.li
    .key(path)
    .class("flex items-center gap-3 py-1.5")
    .children(
      h.span
        .attr("dir", "ltr")
        .class("min-w-0 flex-1 font-mono text-xs wrap-anywhere")
        .children(
          last.ordinal === null
            ? shown
            : h.a
                .attr(
                  "href",
                  AppRoute.Session.href({
                    params: { session: last.session },
                    search: { at: last.ordinal, ...numbered(last.numbering) },
                  }),
                )
                .on("click", Message.Closed())
                .class("block py-1.5 text-accent-text hover:underline")
                .children(shown),
        ),
      h.span
        .class("shrink-0 text-xs text-ink-muted tabular-nums")
        .children(`+${added.toLocaleString()} −${removed.toLocaleString()}`),
      isFilePath(path) &&
        h.a
          .attrs({
            href: AppRoute.Sessions.href({ search: { edited: path } }),
            "aria-label": `Find sessions that edited ${shown}`,
            title: "Find sessions that edited this file",
          })
          .class(
            "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
          )
          .children(Icon(h, History)),
    );
}

function fileList(h: Html.H<Message>, { files, more }: EditedFiles) {
  return [
    h.p
      .key("note")
      .class("text-ink-muted")
      .children(
        files.length === 0
          ? "No edits recorded. Shell commands often change files without a record."
          : "Recorded edits, including by subagents. Shell commands often change files without a record.",
      ),
    files.length > 0 &&
      h.ul
        .key("files")
        .class("mt-2 divide-y divide-line")
        .children(files.map((file) => fileRow(h, file, shownPath(file, files)))),
    more > 0 &&
      h.p
        .key("more")
        .class("mt-2 text-ink-muted")
        .children(`${plural(more, "older file")} not shown.`),
  ];
}

export const EditedFilesDialog = Html.component({
  name: "EditedFilesDialog",
  props: Schema.Struct({ owner: Schema.String, purges: Count, session: SessionId }),
  model: Schema.Struct({}),
  message: Message,
  events: Events,
  queries: { edited: { query: ReadEditedFiles, args: ({ props }) => props } },
})
  .make({
    init: () => ({}),
    update: {
      Closed: ($) => $.emit(Events.Closed()),
      Retried: ($) => $.run(refreshEditedFiles.make({})),
    },
    view: (h) => {
      const { edited } = h.queries;
      const failure = failureOf(edited);

      return Dialog(h, {
        key: "edited-files",
        title: "Edited files",
        open: true,
        onClose: Message.Closed(),
        content: [
          h.div.class("min-h-24 text-sm").children(
            failure !== undefined
              ? h.div
                  .key("failure")
                  .class("space-y-3")
                  .children(
                    h.p
                      .attr("role", "alert")
                      .children(describeFailure(failure, "load the edited files")),
                    Button(h, { onPress: Message.Retried() }).children("Try again"),
                  )
              : AsyncResult.isSuccess(edited)
                ? fileList(h, edited.value)
                : PanelLoading(h, "Loading edited files…", "py-6"),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(ReadEditedFiles.layer));
