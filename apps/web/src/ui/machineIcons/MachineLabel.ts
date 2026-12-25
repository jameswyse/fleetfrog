import { MachineArt } from "./MachineIcon.ts";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export type PicturedMachine = Pick<Machine, "id" | "customIcon" | "info">;

export function MachineLabel<M>(
  h: Html.H<M>,
  {
    key,
    id,
    name,
    machines,
  }: {
    readonly key: string;
    readonly id: string | null;
    readonly name: string;
    readonly machines: ReadonlyArray<PicturedMachine>;
  },
) {
  const machine = machines.find((other) => other.id === id);

  return h.span.children(
    machine !== undefined &&
      h.span
        .key("picture")
        .class("me-1 inline-block align-text-bottom")
        .children(MachineArt(h, { key, machine, className: "w-4.5" })),
    name,
  );
}
