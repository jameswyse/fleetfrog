import { AppWindow, CodeXml, Table, Text } from "lucide";

import { previewKind } from "./previewKind.ts";

import type { ShownFile } from "@fleetfrog/protocol/library/shownItem";

const views = {
  page: {
    shown: { label: "Show the page", icon: AppWindow },
    text: { label: "Show the source", icon: CodeXml },
  },
  table: {
    shown: { label: "Show the table", icon: Table },
    text: { label: "Show the text", icon: Text },
  },
} as const;

export function otherView(
  file: Pick<ShownFile, "mediaType" | "size" | "missing">,
  { showsText }: { readonly showsText: boolean },
) {
  const kind = previewKind(file);

  if (file.missing || (kind !== "page" && kind !== "table")) {
    return null;
  }

  return views[kind][showsText ? "shown" : "text"];
}
