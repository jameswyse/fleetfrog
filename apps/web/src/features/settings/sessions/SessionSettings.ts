import { SidebarPage } from "#/ui/SidebarLayout.ts";

import { Collection } from "./Collection.ts";

import type { Html } from "effect/ui/html";

export function SessionSettings<M>(h: Html.H<M>, { owner }: { readonly owner: string }) {
  return SidebarPage(h, {
    title: "Sessions",
    content: [Collection(h, { key: "collection", props: { owner } })],
  });
}
