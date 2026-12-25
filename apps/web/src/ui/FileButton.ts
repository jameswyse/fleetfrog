import { Icon } from "./Icon.ts";

import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

export function FileButton<M>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly icon?: IconNode;
    readonly accept?: string;
    readonly multiple?: boolean;
    readonly folder?: boolean;
    readonly describedBy?: string;
    readonly invalid?: boolean;
    readonly input?: Renderer.Ref<HTMLInputElement>;
    readonly disabled: boolean;
    readonly onChoose: (files: ReadonlyArray<File>) => M | undefined;
  },
) {
  const { label, icon, accept, multiple = false, describedBy, disabled, onChoose } = options;
  const { folder = false, invalid = false, input } = options;

  return h.label
    .class(
      "relative inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-raised has-focus-visible:ring-2 has-focus-visible:ring-accent has-disabled:cursor-not-allowed has-disabled:opacity-60",
    )
    .children(
      icon && Icon(h, icon),
      label,
      (input === undefined ? h.input : h.input.ref(input))
        .class("absolute inset-0 w-full cursor-pointer opacity-0 disabled:cursor-not-allowed")
        .attrs({
          type: "file",
          accept,
          multiple: multiple ? "" : undefined,
          webkitdirectory: folder ? "" : undefined,
          "aria-label": label,
          "aria-describedby": describedBy,
          "aria-invalid": invalid ? "true" : undefined,
        })
        .disabled(disabled)
        .value("")
        .on("change", ({ files }) => onChoose(files)),
    );
}
