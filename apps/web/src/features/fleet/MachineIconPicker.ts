import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { IconTabs } from "#/ui/IconTabs.ts";
import { IconArt } from "#/ui/machineIcons/MachineIcon.ts";
import { detectedIcon, shownIcon } from "#/ui/machineIcons/shownIcon.ts";
import { SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { NamedMachineIcon } from "@fleetfrog/protocol/domain/machineIcon";

const MachineIconPickerEvents = UiSchema.TaggedEnum({
  Chose: { icon: Schema.NullOr(NamedMachineIcon) },
  ChoseImage: { file: Schema.instanceOf(File) },
  Closed: {},
});

const suggestions = [
  "server",
  "laptop",
  "monitor",
  "pc-case",
  "hard-drive",
  "database",
  "cpu",
  "gpu",
  "memory-stick",
  "circuit-board",
  "microchip",
  "router",
  "ethernet-port",
  "network",
  "wifi",
  "cloud",
  "container",
  "box",
  "terminal",
  "code",
  "bot",
  "brain",
  "sparkles",
  "rocket",
  "house",
  "house-wifi",
  "building",
  "briefcase",
  "warehouse",
  "lamp-desk",
  "gamepad-2",
  "joystick",
  "tv",
  "film",
  "music",
  "camera",
  "cctv",
  "printer",
  "shield",
  "lock",
  "archive",
  "download",
  "zap",
  "flame",
  "snowflake",
  "star",
  "heart",
  "ghost",
];

export const MachineIconPicker = Html.component({
  name: "MachineIconPicker",
  props: Schema.Struct({ machine: Machine, saving: SaveState }),
  model: Schema.Null,
  message: MachineIconPickerEvents,
  events: MachineIconPickerEvents,
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { machine, saving } = h.props;
    const current = shownIcon(machine);

    return h.div.class("flex min-h-0 flex-1 flex-col").children(
      IconTabs(h, {
        props: {
          current: current._tag === "Image" ? null : current,
          image: current._tag === "Image" ? "/machine-icons/" + current.id : null,
          suggestions,
          disabled: false,
        },
        onEmit: (event) => event,
      }),
      h.div.class("mt-4 flex flex-wrap items-center justify-between gap-3").children(
        machine.customIcon === null
          ? h.p.class("text-sm text-ink-muted").children("Matched to this machine automatically.")
          : Button(h, { onPress: MachineIconPickerEvents.Chose({ icon: null }) }).children(
              IconArt(h, {
                key: "detected",
                icon: detectedIcon(machine.info),
                className: "w-6",
              }),
              "Match to this machine",
            ),
        h.div
          .class("ms-auto flex items-center gap-3")
          .children(
            SaveStatus(h, { state: saving }),
            Button(h, { tone: "primary", onPress: MachineIconPickerEvents.Closed() }).children(
              "Done",
            ),
          ),
      ),
    );
  },
});
