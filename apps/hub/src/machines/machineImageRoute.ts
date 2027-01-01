import { Effect, Option } from "effect";

import { pictureBytes } from "../icons/iconPictures.ts";
import { imageRoute } from "../images/imageRoute.ts";
import { MachineStore } from "./machineStore.ts";

export const MachineImageRoute = imageRoute("/machine-icons", (id) =>
  id.startsWith("device:")
    ? Effect.sync(() => {
        const data = pictureBytes(id);

        return data ? Option.some({ mediaType: "image/png" as const, data }) : Option.none();
      })
    : MachineStore.use((machines) => machines.findImage(id)),
);
