import { frogArt, Wordmark } from "#/ui/Logo.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

const lilyPad = "M79 122L148.3 114.5A80 15 0 1 1 130.4 110.5Z";
const rippleWidths = [100, 150, 215, 300, 405, 530, 675];

const distantPads = [
  "translate(120 0) scale(0.55)",
  "translate(330 45) scale(-0.95 0.95)",
  "translate(40 88) scale(0.38)",
];

const aroundFrog = { viewBox: "0 3 158 137", "aria-hidden": "true" } as const;

const overRipples =
  "relative w-fit before:absolute before:-inset-x-8 before:-inset-y-6 before:-z-10 before:bg-water before:blur-lg";

export function PondBanner<M, R = never>(
  h: Html.H<M>,
  {
    version,
    hops,
    onPressFrog,
    update,
  }: {
    readonly version: string;
    readonly hops: number;
    readonly onPressFrog: M;
    readonly update: View.Content<M, R> | null;
  },
) {
  return h.header.class("@container relative isolate overflow-hidden bg-water").children(
    h.svg
      .attrs({ viewBox: "0 0 340 175", "aria-hidden": "true" })
      .class("absolute end-6 top-8 -z-10 hidden w-md fill-lily-pad @min-[60rem]:block")
      .children(
        distantPads.map((transform) => h.path.key(transform).attrs({ d: lilyPad, transform })),
      ),
    h.div
      .class(
        "grid items-end gap-x-5 gap-y-4 px-4 pt-14 pb-9 @min-[17rem]:grid-cols-[auto_minmax(0,1fr)] @min-[36rem]:gap-x-12 @min-[36rem]:gap-y-3 @min-[36rem]:px-16 @min-[36rem]:pt-20 @min-[36rem]:pb-14",
      )
      .children(
        h.div
          .class(overRipples, update === null && "@min-[36rem]:pb-3")
          .children(
            h.h1
              .attrs({ tabindex: "-1", autofocus: "" })
              .class("outline-none")
              .children(Wordmark(h, "h-9 w-auto max-w-full @min-[36rem]:h-16")),
            h.p.class("mt-2 text-sm tabular-nums @min-[36rem]:text-lg").children(version),
          ),
        h.div
          .class(
            "relative -order-1 w-32 @min-[36rem]:w-56",
            update !== null && "@min-[36rem]:row-span-2",
          )
          .children(
            h.svg
              .attrs(aroundFrog)
              .class("pointer-events-none absolute inset-0 -z-20 size-full overflow-visible")
              .children(
                rippleWidths.map((width, ring) =>
                  h.ellipse
                    .key(`${ring}:${hops}`)
                    .attrs({
                      cx: "79",
                      cy: "124",
                      rx: String(width),
                      ry: String(width / 5),
                      "vector-effect": "non-scaling-stroke",
                    })
                    .style({ "--ring": String(ring), opacity: String(0.6 - ring * 0.08) })
                    .class("fill-none stroke-ripple stroke-2 ripple-out"),
                ),
              ),
            h.button
              .attrs({ type: "button", "aria-label": "Make the frog hop" })
              .on("click", onPressFrog)
              .class("block w-full rounded-[2rem]")
              .children(
                h.svg
                  .attrs(aroundFrog)
                  .class("block h-auto w-full overflow-visible")
                  .children(
                    h.path.attr("d", lilyPad).class("fill-lily-pad"),
                    h.g
                      .key(String(hops))
                      .class(hops === 0 ? "hop-on-arrival" : "hop")
                      .children(frogArt(h)),
                  ),
              ),
          ),
        update !== null &&
          h.div
            .class(
              overRipples,
              "@min-[17rem]:col-span-2 @min-[36rem]:col-span-1 @min-[36rem]:col-start-2",
            )
            .children(update),
      ),
  );
}
