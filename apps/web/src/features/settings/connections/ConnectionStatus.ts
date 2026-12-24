import { TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";

import type { DateTime } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function ConnectionStatus<M, R>(
  h: Html.H<M>,
  {
    title,
    reading,
    readAt,
    failure,
    disconnect,
    details = [],
  }: {
    readonly title: string;
    readonly reading: string;
    readonly readAt: DateTime.Utc | null;
    readonly failure: string | null;
    readonly disconnect: View.Content<M, R>;
    readonly details?: ReadonlyArray<View.Content<M, R> | false>;
  },
) {
  return SettingsSection(h, {
    title: "Connection",
    children: [
      h.div
        .attr("role", "status")
        .class("empty:sr-only")
        .children(
          failure !== null &&
            h.p
              .class("flex gap-3 px-5 py-4 text-sm font-medium text-danger")
              .children(
                Icon(h, TriangleAlert, "mt-0.5 shrink-0"),
                h.span.class("min-w-0 wrap-anywhere").children(failure),
              ),
        ),
      SettingsRow(h, {
        title,
        description:
          readAt === null
            ? failure === null
              ? reading
              : "Nothing read yet"
            : h.span.children(
                "Last read ",
                RelativeTime(h, { key: "read", props: { at: readAt } }),
              ),
        control: disconnect,
      }),
      ...details,
    ],
  });
}
