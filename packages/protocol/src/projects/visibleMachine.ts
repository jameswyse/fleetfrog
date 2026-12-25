import { Schema, Struct } from "effect";

import { Connection } from "../domain/fleet.ts";
import { MachineInfo, SystemUsage } from "../domain/machine.ts";
import { MachineFeatures, MachinePurpose } from "../domain/machineFeature.ts";
import { MachineLinks } from "../domain/machineLink.ts";
import { SessionVersion } from "../domain/sessionVersion.ts";
import { Id } from "./projectFields.ts";

export const VisibleMachine = Schema.Struct({
  machineId: Id,
  label: Schema.String,
  purpose: Schema.NullOr(MachinePurpose),
  links: MachineLinks,
  features: MachineFeatures,
  ...Struct.pick(MachineInfo.fields, [
    "hostname",
    "platform",
    "agentVersion",
    "agentCommit",
    "system",
  ]),
  connection: Schema.Union([
    Connection.cases.Online.mapFields(Struct.omit(["capabilities"])),
    Connection.cases.Offline,
  ]),
  usage: Schema.NullOr(SystemUsage),
  t3CodeVersion: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sessionVersions: Schema.optionalKey(
    Schema.Array(SessionVersion.mapFields(Struct.omit(["machine"]))),
  ),
});
export type VisibleMachine = typeof VisibleMachine.Type;
