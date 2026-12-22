import { ChevronDown } from "lucide";

import { Icon } from "./Icon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

const tones = {
  regular: "border-ink-muted bg-surface text-base sm:text-sm",
  soft: "border-line bg-surface text-base sm:text-sm",
} as const;

export function Select<M, R>(
  h: Html.H<M>,
  options: {
    element: Omit<Html.H<M>["select"], never>;
    tone?: keyof typeof tones;
    className?: string;
    children: View.Children<M, R>;
  },
) {
  return h.span
    .class("relative block min-w-0 " + (options.className ?? ""))
    .children(
      options.element
        .class(
          "block min-h-9 w-full appearance-none truncate rounded-md border ps-2.5 pe-9 disabled:cursor-not-allowed disabled:opacity-60 " +
            tones[options.tone ?? "regular"],
        )
        .children(options.children),
      Icon(
        h,
        ChevronDown,
        "pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-ink-muted",
      ),
    );
}
