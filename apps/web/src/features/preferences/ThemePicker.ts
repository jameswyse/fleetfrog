import { Monitor, Moon, Sun } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

import type { ColorScheme } from "@fleetfrog/protocol/domain/preferences";

const schemes = [
  ["system", "System", Monitor],
  ["light", "Light", Sun],
  ["dark", "Dark", Moon],
] as const;

export function ThemePicker<M>(
  h: Html.H<M>,
  {
    colorScheme,
    labelledBy,
    onPick,
    className = "",
  }: {
    colorScheme: ColorScheme;
    labelledBy: string;
    onPick: (value: ColorScheme) => M;
    className?: string;
  },
) {
  return h.div
    .attrs({ role: "group", "aria-labelledby": labelledBy })
    .class("grid grid-cols-3 gap-0.5 max-xs:grid-cols-1 rounded-md bg-canvas p-0.5 " + className)
    .children(
      schemes.map(([value, label, icon]) =>
        h.button
          .attrs({
            type: "button",
            "aria-pressed": colorScheme === value ? "true" : "false",
          })
          .class(
            "flex min-h-7 items-center justify-center gap-1.5 rounded px-2 text-xs pointer-coarse:min-h-9 text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-sm",
          )
          .on("click", onPick(value))
          .children(Icon(h, icon, "size-3.5"), label),
      ),
    );
}
