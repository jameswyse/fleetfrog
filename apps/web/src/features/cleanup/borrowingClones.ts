import { TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

import type { Inspection } from "@fleetfrog/protocol/domain/trash";

const list = new Intl.ListFormat("en-AU", { type: "conjunction" });
const mostNamed = 5;

type Clones = NonNullable<Inspection["borrowingClones"]>;
type Action = "Archive" | "Trash" | "Delete";

const lasting: Record<Action, string> = {
  Archive: ", until you unarchive it",
  Trash: ", until you restore it",
  Delete: ", and you can't undo it",
};

export function brokenClones({ items, total }: Clones, action: Action) {
  const named = items.slice(0, mostNamed);
  const more = total - named.length;
  const names = list.format([...named, ...(more > 0 ? [`${more.toLocaleString()} more`] : [])]);

  const clones =
    total === 1
      ? "another clone that borrows"
      : `${total.toLocaleString()} other clones that borrow`;

  return `This breaks ${clones} its Git history${lasting[action]}: ${names}`;
}

export function BrokenClonesWarning<M>(h: Html.H<M>, clones: Clones, action: Action) {
  return h.p
    .class(
      "flex items-start gap-2 rounded-md border border-changes/40 bg-changes-soft px-3 py-2 text-changes",
    )
    .children(
      Icon(h, TriangleAlert, "mt-0.5 size-6"),
      h.span.class("min-w-0 wrap-anywhere").children(brokenClones(clones, action)),
    );
}
