import { ArchiveItemDialog } from "./archive/ArchiveItemDialog.ts";
import { MoveItemDialog, type ProjectChoices } from "./folders/MoveItemDialog.ts";

import type { Html } from "effect/ui/html";

import type { ItemRequest } from "./itemMenu.ts";
import type { ItemResult } from "./itemRequests.ts";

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
  const { item, title, project, folder } = request.item;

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

    case "CopyLink":
    case "Pin":
    case "Unpin":
    case "Restore":
    case "Trash":
      return null;

    default: {
      const _exhaustive: never = request.action;

      return _exhaustive;
    }
  }
}
