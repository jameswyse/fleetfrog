import { Schema } from "effect";

export const PreviewPlace = Schema.Literals(["dashboard", "chat"]);
type PreviewPlace = typeof PreviewPlace.Type;

export const previewAdvice = {
  dashboard: {
    open: "Download it to open it.",
    readRest: "Download the file to read the rest.",
    reload: "Reload the page to try again, or download the file.",
  },
  chat: {
    open: "Open it in FleetFrog to download it.",
    readRest: "Open it in FleetFrog to read the rest.",
    reload: "Open it in FleetFrog instead.",
  },
} satisfies Record<PreviewPlace, Record<string, string>>;
