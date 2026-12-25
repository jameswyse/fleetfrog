import type { Html } from "effect/ui/html";

export function Gauge<M>(
  h: Html.H<M>,
  {
    share,
    addedShare = 0,
    problem,
    fill = "fill-clean",
    ticks = true,
  }: {
    readonly share: number;
    readonly addedShare?: number;
    readonly problem: boolean;
    readonly fill?: string;
    readonly ticks?: boolean;
  },
) {
  const tone =
    (problem ? "fill-danger" : fill) +
    " motion-safe:transition-[width] motion-safe:duration-300 motion-safe:ease-out";

  return h.svg
    .attrs({ viewBox: "0 0 100 1", preserveAspectRatio: "none", "aria-hidden": "true" })
    .class("block w-full rounded-xs bg-chip " + (ticks ? "h-1.75" : "h-1.5"))
    .children(
      h.rect
        .key("before")
        .attrs({ width: String((share - addedShare) * 100), height: "1" })
        .class(tone),
      addedShare > 0 &&
        h.rect
          .key("added")
          .attrs({
            x: String((share - addedShare) * 100),
            width: String(addedShare * 100),
            height: "1",
          })
          .class(tone + " opacity-45"),
      ticks &&
        ["25", "50", "75"].map((x) =>
          h.line
            .key(x)
            .attrs({ x1: x, x2: x, y1: "0", y2: "1" })
            .class("stroke-surface stroke-1 [vector-effect:non-scaling-stroke]"),
        ),
    );
}
