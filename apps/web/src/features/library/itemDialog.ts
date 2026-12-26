import { ArchiveItemDialog } from "./archive/ArchiveItemDialog.ts";
import { MoveItemDialog, type ProjectChoices } from "./folders/MoveItemDialog.ts";
import { trashResult, type ItemResult } from "./itemRequests.ts";
import { ConfirmTrash } from "./trash/ConfirmTrash.ts";

import type { Html } from "effect/ui/html";

import type { ItemRequest } from "./itemMenu.ts";

export function itemDialog<M>(
  h: Html.H<M>,
  options: {
    readonly owner: string;
    readonly request: ItemRequest;
    readonly projects: typeof ProjectChoices.Type;
    readonly onClose: M;
    readonly onFinish: (result: ItemResult) => M;
  },
) {
  const { owner, request, projects, onClose, onFinish } = options;
  const { item, title, project, folder, results } = request.item;

  switch (request.action) {
    case "Move":
      return MoveItemDialog(h, {
        key: "move",
        props: { owner, item, project, folder, projects, subject: title },
        onEmit: {
          Closed: () => onClose,
          Moved: () => onFinish({ done: `Moved ${title}`, problem: null }),
        },
      });

    case "Archive":
      return ArchiveItemDialog(h, {
        key: "archive",
        props: { owner, item, subject: title },
        onEmit: {
          Closed: () => onClose,
          Archived: () => onFinish({ done: `Archived ${title}`, problem: null }),
        },
      });

    case "Trash":
      return ConfirmTrash(h, {
        key: "trash",
        props: {
          owner,
          subject: title,
          deletion: {
            target: { item, version: null },
            name: "item",
            results: results.map((result) => result.title),
          },
        },
        onEmit: {
          Cancelled: () => onClose,
          Finished: ({ outcome }) => onFinish(trashResult(title, outcome)),
        },
      });

    case "CopyLink":
    case "Pin":
    case "Unpin":
    case "Restore":
      return null;

    default: {
      const _exhaustive: never = request.action;

      return _exhaustive;
    }
  }
}
