import { isOutdated } from "#/rpc/keepLoaded.ts";

import { Button } from "./Button.ts";

import type { Html } from "effect/ui/html";

import type { LoadResult } from "#/rpc/keepLoaded.ts";

export function RefreshNotice<M>(
  h: Html.H<M>,
  {
    subject,
    results,
    onRetry,
    className = "",
  }: {
    subject: string;
    results: ReadonlyArray<LoadResult>;
    onRetry: M;
    className?: string;
  },
) {
  const failed = isOutdated(results);

  return h.div
    .key("refresh-notice")
    .attr("role", "status")
    .class("refresh-notice " + (failed ? `floating-notice text-sm ${className}` : "sr-only"))
    .children(
      failed &&
        h.div.class("flex items-center gap-3").children(
          h.p.children(`Couldn’t refresh ${subject}. It may be out of date.`),
          Button(h, {
            size: "compact",
            className: "pointer-events-auto max-md:min-h-11",
            disabled: results.some(({ waiting }) => waiting),
            focusableWhenDisabled: true,
            onPress: onRetry,
          }).children("Try again"),
        ),
    );
}
