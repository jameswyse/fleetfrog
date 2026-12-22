import { SidebarPage } from "#/ui/SidebarLayout.ts";

import { Collection } from "./Collection.ts";
import { DeletionReceipts } from "./DeletionReceipts.ts";

import type { Html } from "effect/ui/html";

export function SessionSettings<M>(
  h: Html.H<M>,
  { owner, admin }: { readonly owner: string; readonly admin: boolean },
) {
  return SidebarPage(h, {
    title: "Sessions",
    content: [
      admin && Collection(h, { key: "collection", props: { owner } }),
      DeletionReceipts(h, { key: "receipts", props: { owner } }),
    ],
  });
}
