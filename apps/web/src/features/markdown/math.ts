import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import type { Html } from "effect/ui/html";

const draw = Mount.make(
  "Markdown/math",
  { args: { expression: Schema.String, display: Schema.Boolean } },
  (element: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ expression, display }) =>
      Effect.tryPromise({
        try: async () => {
          element.replaceChildren();
          const { renderMath } = await import("./renderMath.ts");
          renderMath(element, { expression, display });
        },
        catch: () => "Unavailable" as const,
      }).pipe(Effect.ignore),
    ).pipe(Effect.as(Component.noop)),
);

export function equation<M>(
  h: Html.H<M>,
  {
    expression,
    fallback,
    display,
  }: {
    readonly expression: string;
    readonly fallback: string;
    readonly display: boolean;
  },
) {
  return h.span
    .attr("dir", "ltr")
    .attr("title", expression)
    .class(
      "fades-at-ends max-w-full overflow-x-auto overscroll-x-contain " +
        (display ? "block py-2 text-center" : "inline-block align-middle"),
    )
    .children(
      h.span.class("peer").onMount(draw({ expression, display })),
      h.span.class("hidden font-mono whitespace-pre-wrap peer-empty:inline").children(fallback),
    );
}
