import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import { EditedFilesDialog } from "./EditedFilesDialog.ts";
import { SessionChangeDialog } from "./SessionChangeDialog.ts";
import { describeFailure, failureOf } from "./sessionFailure.ts";
import { SessionRequest } from "./sessionMenu.ts";
import { ReadOutline, refreshOutline, refreshSessions } from "./sessionQueries.ts";

const Events = UiSchema.TaggedEnum({ Closed: {}, Moved: {}, Deleted: {} });

const Message = UiSchema.TaggedEnum({
  Closed: {},
  Moved: {},
  Deleted: {},
  Outdated: {},
  Retried: {},
});

export const SessionRequestDialog = Html.component({
  name: "SessionRequestDialog",
  props: Schema.Struct({
    owner: Schema.String,
    purges: Count,
    request: SessionRequest,
    snapshot: Schema.NullOr(ProjectSnapshot),
  }),
  model: Schema.Null,
  message: Message,
  events: Events,
  queries: {
    outline: {
      query: ReadOutline,
      args: ({ props: { owner, purges, request } }) =>
        request.action === "Files" ? undefined : { owner, purges, session: request.session },
    },
  },
})
  .make({
    init: () => null,
    update: {
      Closed: ($) => $.emit(Events.Closed()),
      Moved: ($) => $.emit(Events.Moved()),
      Deleted: ($) => $.emit(Events.Deleted()),
      Outdated: ($) => $.run(refreshOutline.make({}), refreshSessions.make({})),
      Retried: ($) => $.run(refreshOutline.make({})),
    },
    view: (h) => {
      const { owner, purges, request, snapshot } = h.props;
      const { session: id, action } = request;
      const { outline } = h.queries;

      if (action === "Files") {
        return EditedFilesDialog(h, {
          key: "files",
          props: { owner, purges, session: id },
          onEmit: { Closed: () => Message.Closed() },
        });
      }

      const loaded = loadedValue(outline);
      const failure = failureOf(outline);

      return SessionChangeDialog(h, {
        key: action,
        props: {
          owner,
          id,
          session: loaded?.session ?? null,
          otherCopies: loaded?.otherCopies ?? 0,
          unloaded: failure === undefined ? null : describeFailure(failure, "load the session"),
          snapshot,
          change: action,
        },
        onEmit: {
          Closed: () => Message.Closed(),
          Moved: () => Message.Moved(),
          Deleted: () => Message.Deleted(),
          Outdated: () => Message.Outdated(),
          Retried: () => Message.Retried(),
        },
      });
    },
  })
  .pipe(Component.provide(ReadOutline.layer));
