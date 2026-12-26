import { Button, Spinner } from "#/ui/Button.ts";
import { focusNewRows, rowControls } from "#/ui/focusNewRows.ts";

import type { Query } from "effect/ui";
import type { Html } from "effect/ui/html";

export const emptyPanel =
  "flex flex-col items-center gap-3 rounded-xl border border-line bg-surface px-4 py-12 text-center text-sm wrap-anywhere text-ink-muted";

export const loadFailed = <M>(h: Html.H<M>, message: string, onRetry: M) =>
  h.div
    .key("failure")
    .class(emptyPanel)
    .children(
      h.p.attr("role", "alert").class("max-w-lg text-ink").children(message),
      Button(h, { onPress: onRetry }).children("Try again"),
    );

export function showMore<M, E>(
  h: Html.H<M>,
  options: {
    readonly more: Query.More<E>;
    readonly label: string;
    readonly note?: string | null;
    readonly className?: string;
    readonly describe: (error: E) => string;
    readonly onPress: M;
  },
) {
  const { more, label, note, className = "", describe, onPress } = options;

  return (
    more._tag !== "End" &&
    h.div
      .key("more")
      .onMount(focusNewRows({ rows: rowControls }))
      .class("flex flex-col items-center gap-2 text-sm " + className)
      .children(
        more._tag === "Failed" &&
          h.p.attr("role", "alert").class("text-danger").children(describe(more.error)),
        note && h.p.key("note").class("text-ink-muted").children(note),
        Button(h, {
          disabled: more._tag === "Loading",
          focusableWhenDisabled: true,
          onPress,
        }).children(
          more._tag === "Loading" && Spinner(h),
          more._tag === "Failed" ? "Try again" : label,
        ),
      )
  );
}
