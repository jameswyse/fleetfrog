import { Schema, Struct } from "effect";

import { Connection } from "../domain/fleet.ts";
import { MachineInfo, SystemUsage } from "../domain/machine.ts";
import { Id } from "./projectFields.ts";

export const VisibleMachine = Schema.Struct({
  machineId: Id,
  label: Schema.String,
  ...Struct.pick(MachineInfo.fields, ["hostname", "platform", "system"]),
  connection: Schema.Union([
    Connection.cases.Online.mapFields(Struct.omit(["capabilities"])),
    Connection.cases.Offline,
  ]),
  usage: Schema.NullOr(SystemUsage),
});
export type VisibleMachine = typeof VisibleMachine.Type;
