import { AppWindow, CodeXml, PanelTop, Rows4, Table, Text } from "lucide";

import { previewKind, type PreviewKind } from "./previewKind.ts";

import type { ShownFile } from "@fleetfrog/protocol/library/shownItem";

import type { PreviewPlace } from "./previewPlace.ts";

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

const firstRows = {
  data: { label: "Use the first row as data", icon: Rows4 },
  headings: { label: "Use the first row as headings", icon: PanelTop },
} as const;

const rowKinds = new Set<PreviewKind>(["table", "workbook"]);

export function otherFirstRow(
  file: Pick<ShownFile, "mediaType" | "size" | "missing">,
  {
    showsText,
    firstRowIsData,
    place,
  }: {
    readonly showsText: boolean;
    readonly firstRowIsData: boolean;
    readonly place: typeof PreviewPlace.Type;
  },
) {
  if (file.missing || showsText || !rowKinds.has(previewKind(file, place))) {
    return null;
  }

  return firstRows[firstRowIsData ? "headings" : "data"];
}
