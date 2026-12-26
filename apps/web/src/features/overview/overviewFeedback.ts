import { X } from "lucide";

import { Button, Spinner } from "#/ui/Button.ts";
import { focusNewRows, rowControls } from "#/ui/focusNewRows.ts";
import { Icon } from "#/ui/Icon.ts";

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

export interface ActiveFacet<Patch> {
  readonly id: string;
  readonly label: string;
  readonly patch: Patch;
}

export const searchingStatus = <M>(h: Html.H<M>) =>
  h.span.key("searching").class("appears-late").children("Searching…");

export function facetChips<M, Patch>(
  h: Html.H<M>,
  options: {
    readonly facets: ReadonlyArray<ActiveFacet<Patch>>;
    readonly searching: boolean;
    readonly status: string | null;
    readonly onRemove: (patch: Patch) => M;
  },
) {
  const { facets, searching, status, onRemove } = options;

  return h.div
    .key("facets")
    .class("flex min-h-8 flex-wrap items-center gap-2 text-sm")
    .children(
      facets.map(({ id, label, patch }) =>
        h.button
          .key(id)
          .attrs({ type: "button", "aria-label": `Remove filter: ${label}` })
          .on("click", onRemove(patch))
          .class(
            "inline-flex min-h-8 max-w-60 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[0.8125rem] hover:bg-surface-raised",
          )
          .children(
            h.span.class("truncate").children(label),
            Icon(h, X, "size-3.5 shrink-0 text-ink-muted"),
          ),
      ),
      h.span
        .key("found")
        .attr("aria-hidden", "true")
        .class("text-ink-muted tabular-nums")
        .children(
          searching
            ? h.span
                .key("searching")
                .class("appears-late flex items-center gap-2")
                .children(Spinner(h), "Searching…")
            : status,
        ),
    );
}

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
