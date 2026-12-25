import { FrogMark } from "#/ui/Logo.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function SignedOutPage<M>(
  h: Html.H<M>,
  { title, children }: { readonly title: string; readonly children: View.Children<M, never> },
) {
  return h.main
    .class(
      "relative isolate flex min-h-dvh flex-col items-center justify-center overflow-hidden px-4 py-16",
    )
    .children(
      h.div
        .attr("aria-hidden", "true")
        .class(
          "pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(48rem_32rem_at_50%_18%,color-mix(in_oklab,var(--logo-frog)_16%,transparent),transparent_70%)]",
        ),
      h.div
        .class("w-full max-w-sm")
        .children(
          FrogMark(
            h,
            "rise-in mx-auto h-auto w-40 max-w-full drop-shadow-[0_12px_24px_color-mix(in_oklab,var(--logo-frog)_35%,transparent)]",
          ),
          h.h1
            .class(
              "rise-in mt-8 text-center text-2xl font-semibold tracking-tight text-balance [animation-delay:100ms]",
            )
            .children(title),
          h.div
            .class("mt-8")
            .children(
              h.div
                .class(
                  "rise-in space-y-5 rounded-2xl bg-surface p-6 shadow-[0_0_0_1px_var(--line),0_1px_2px_oklch(0_0_0/0.04),0_12px_32px_-8px_oklch(0_0_0/0.12)] [animation-delay:200ms] sm:p-8",
                )
                .children(children),
            ),
        ),
    );
}
