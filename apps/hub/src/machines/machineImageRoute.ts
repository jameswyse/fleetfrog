import { imageRoute } from "../images/imageRoute.ts";
import { MachineStore } from "./machineStore.ts";

export const MachineImageRoute = imageRoute("/machine-icons", (id) =>
  MachineStore.use((machines) => machines.findImage(id)),
);
