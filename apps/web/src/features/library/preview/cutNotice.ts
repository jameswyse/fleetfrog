import { formatBytes } from "#/ui/formatBytes.ts";

import { openInLibrary } from "./previewNotice.ts";
import { previewAdvice, type PreviewPlace } from "./previewPlace.ts";
import { shownTextBytes } from "./ReadText.ts";

import type { Html } from "effect/ui/html";

export const cutNotice = <M>(
  h: Html.H<M>,
  size: number,
  place: typeof PreviewPlace.Type,
  standaloneFrom?: string,
  className = "border-t border-line pt-4",
) =>
  size > shownTextBytes &&
  h.p
    .key("cut")
    .class(`${className} text-ink-muted`)
    .children(
      `This is the first ${formatBytes(shownTextBytes)} of ${formatBytes(size)}. `,
      standaloneFrom ? openInLibrary(h, standaloneFrom) : previewAdvice[place].readRest,
    );
