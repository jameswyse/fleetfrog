import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";

import { FailureNotice } from "./FailureNotice.ts";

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
    actions,
  }: {
    readonly title: string;
    readonly reading: string;
    readonly readAt: DateTime.Utc | null;
    readonly failure: string | null;
    readonly actions: View.Children<M, R>;
  },
) {
  return SettingsSection(h, {
    title: "Connection",
    children: [
      FailureNotice(h, failure),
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
        control: h.div.class("flex flex-wrap gap-2").children(actions),
      }),
    ],
  });
}
