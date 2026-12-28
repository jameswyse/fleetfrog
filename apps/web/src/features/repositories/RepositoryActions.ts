import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CloneDialog } from "../actions/CloneDialog.ts";
import { PullDialog } from "../actions/PullDialog.ts";
import { GroupDialog } from "./GroupDialog.ts";
import { rowFor, originalFleet, cloneRepository } from "./renamedRepositories.ts";
import {
  RepositoryActionMenu,
  RepositoryDialog,
  RepositoryTarget,
} from "./RepositoryActionMenu.ts";
import { rowScope } from "./repositoryBatch.ts";

import type { RepositoryFleet } from "./repositoryFleet.ts";

export function RepositoryActionDialog<M>(
  h: Html.H<M>,
  fleet: RepositoryFleet,
  dialog: typeof RepositoryDialog.Type,
  close: () => M,
) {
  const onEmit = { Closed: close, Started: close };
  const key = dialog.repository;
  const row = rowFor(fleet, key);

  switch (dialog.action) {
    case "Create":
      return GroupDialog(h, {
        key: dialog.id,
        props: {
          repositories: fleet.repositories,
          id: dialog.id,
          name: null,
          initialMembers: [key],
        },
        onEmit: { Closed: close },
      });
    case "Pull":
      return PullDialog(h, {
        key,
        props: {
          fleet: originalFleet(fleet),
          scope: row ? rowScope(row) : { _tag: "Repository", repositoryKey: key },
        },
        onEmit,
      });
    case "Clone":
      return CloneDialog(h, {
        key,
        props: {
          fleet,
          repository: cloneRepository(fleet, key),
        },
        onEmit,
      });

    default: {
      const _exhaustive: never = dialog;

      return _exhaustive;
    }
  }
}

const Message = UiSchema.TaggedEnum({ Opened: { dialog: RepositoryDialog }, Closed: {} });

export const RepositoryActions = Html.component({
  name: "RepositoryActions",
  props: RepositoryTarget,
  model: Schema.NullOr(RepositoryDialog),
  message: Message,
}).make({
  init: () => null,
  update: { Opened: (_, { dialog }) => dialog, Closed: () => null },
  view: (h, dialog) =>
    h.div.class("contents").children(
      RepositoryActionMenu(h, {
        key: h.props.repository.key,
        props: { ...h.props, active: dialog !== null },
        onEmit: { Opened: Message.Opened },
      }),
      dialog !== null && RepositoryActionDialog(h, h.props.fleet, dialog, () => Message.Closed()),
    ),
});
