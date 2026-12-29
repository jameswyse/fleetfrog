import { frogArt } from "#/ui/Logo.ts";

import type { Html } from "effect/ui/html";

export function Pond<M>(h: Html.H<M>) {
  return h.svg
    .class(
      "pointer-events-none absolute end-0 bottom-0 -z-10 w-[clamp(180px,23vw,360px)] @max-[15rem]:hidden max-md:top-0 max-md:w-[150px] max-[365px]:w-[130px]",
    )
    .attrs({ viewBox: "0 0 320 136", "aria-hidden": "true", fill: "none" })
    .children(
      h.g
        .attrs({ stroke: "var(--ripple)", "stroke-linecap": "round", "stroke-width": "1.6" })
        .children(
          h.path.attrs({
            opacity: ".65",
            d: "M8 83h33m-8 7h24m-37 24h51m193-37h35m-62 41h18M76 38h28m-38 6h16m106-14h50m-4 7h14",
          }),
          h.ellipse
            .class("pond-ripple")
            .attrs({ cx: "158", cy: "94", rx: "89", ry: "18", opacity: ".55" }),
          h.ellipse.attrs({
            cx: "158",
            cy: "94",
            rx: "111",
            ry: "26",
            "stroke-dasharray": "52 38 91 30 32 57 61 27 40 80",
            opacity: ".7",
          }),
        ),
      h.g.attrs({ fill: "var(--lily-pad)" }).children(
        h.path.attrs({ d: "M71 66l-20-4a25 7 0 1 1-2 6z", transform: "rotate(-8 71 66)" }),
        h.path.attrs({ d: "M259 65l17-4a21 6 0 1 0 2 6z" }),
        h.path.attrs({
          d: "M161 97l54-6a63 15 0 1 0 3 9z",
          fill: "var(--section)",
          opacity: ".63",
        }),
        h.path.attrs({ d: "M161 93l54-6a63 15 0 1 0 3 9z" }),
      ),
      h.g.class("pond-frog").children(
        h.ellipse.attrs({
          cx: "158",
          cy: "89",
          rx: "39",
          ry: "5",
          fill: "#073E30",
          opacity: ".19",
        }),
        h.g.attr("transform", "translate(109 15.35) scale(.6125)").children(frogArt(h)),
        h.g
          .attrs({
            stroke: "#073E30",
            "stroke-width": "3",
            fill: "#78DF3E",
            "stroke-linejoin": "round",
          })
          .children(
            h.path.attrs({ d: "M121 83q-3-6 3-6l13 6q4 4-1 7l-15-1q-5-1 0-6Z" }),
            h.path.attrs({ d: "M193 83q3-6-3-6l-13 6q-4 4 1 7l15-1q5-1 0-6Z" }),
          ),
      ),
      h.g.attrs({ transform: "translate(246 59)" }).children(
        h.path.attrs({ d: "M0 0Q-2-11 5-15Q11-6 7 0", fill: "var(--sync)" }),
        h.path.attrs({
          d: "M5 1Q-7 2-10-8Q1-8 5 1M5 1Q17 2 20-8Q9-8 5 1",
          fill: "var(--chart-3)",
        }),
        h.path.attrs({ d: "M5 1Q-1-5 5-10Q11-5 5 1", fill: "var(--surface)" }),
      ),
      h.g
        .attrs({ stroke: "var(--section)", "stroke-linecap": "round", "stroke-width": "2" })
        .children(
          h.path.attrs({ d: "M294 105q-1-25-10-56m16 53q10-29 8-65m-33 71q-2-21-11-30" }),
          h.path.attrs({ "stroke-width": "7", d: "M284 49l-4-15m28 4 1-15" }),
          h.path.attrs({
            fill: "var(--section)",
            d: "M308 103q4-23 20-38l-9 37m-39 6q-4-24-7-29 10 9 13 29m11-5q-5-25 1-45 5 27 3 45Z",
          }),
        ),
      h.path.attrs({
        d: "M256 108h68m-54 6h26",
        stroke: "var(--ripple)",
        "stroke-width": "2",
        "stroke-linecap": "round",
      }),
    );
}
