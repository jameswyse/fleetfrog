import { Effect, Option } from "effect";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { pictureBytes } from "../icons/iconPictures.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { mobilePictureRoute } from "./mobilePictureRoute.ts";

import type { MachineIcon } from "@fleetfrog/protocol/domain/machineIcon";

const directory = "/mobile/v1/machine-icons";

export function chosenIcon(icon: MachineIcon | null) {
  switch (icon?._tag) {
    case "Symbol":
      return { icon: icon.name };
    case "Logo":
      return { iconUrl: `${directory}/logo:${icon.name}` };
    case "Image":
      return { iconUrl: `${directory}/${icon.id}` };
    case "Device":
    case undefined:
      return {};

    default: {
      const _exhaustive: never = icon;

      return _exhaustive;
    }
  }
}

const findIcon = Effect.fnUntraced(function* (name: string) {
  if (name.startsWith("logo:")) {
    return Option.fromNullOr(pictureBytes(name)).pipe(Option.map((data) => ({ data })));
  }

  const { role } = yield* CurrentCaller;
  const { machines } = yield* FleetFeed.use((feed) => feed.current(role));

  const inUse = machines.some(
    ({ customIcon }) => customIcon?._tag === "Image" && customIcon.id === name,
  );

  return inUse ? yield* MachineStore.use((store) => store.findImage(name)) : Option.none();
});

export const MobileMachineIconRoute = mobilePictureRoute(directory, findIcon);
