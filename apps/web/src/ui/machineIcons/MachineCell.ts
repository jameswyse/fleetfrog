import { MachineArt } from "./MachineIcon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { PicturedMachine } from "./MachineLabel.ts";

export function MachineCell<M>(
  h: Html.H<M>,
  {
    key,
    id,
    name,
    machines,
  }: {
    readonly key: string;
    readonly id: string | null;
    readonly name: View.Children<M, never>;
    readonly machines: ReadonlyArray<PicturedMachine>;
  },
) {
  const machine = machines.find((other) => other.id === id);

  return h.span
    .class("flex items-center gap-2")
    .children(
      machine !== undefined && MachineArt(h, { key: `machine-${key}`, machine, className: "w-6" }),
      h.span.class("truncate").children(name),
    );
}
