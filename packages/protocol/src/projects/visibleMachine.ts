import { Schema, Struct } from "effect";

import { replyName } from "#replyName";

import { CodingAgentProgram } from "../domain/codingAgent.ts";
import { Connection } from "../domain/fleet.ts";
import { MachineInfo, SystemUsage } from "../domain/machine.ts";
import { MachineFeatures, MachinePurpose } from "../domain/machineFeature.ts";
import { MachineLinks } from "../domain/machineLink.ts";
import { SshName } from "../domain/sshName.ts";
import { Id } from "./projectFields.ts";

export const VisibleMachine = Schema.Struct({
  machineId: Id,
  label: Schema.String,
  includeInFleetStats: Schema.optionalKey(Schema.Boolean),
  sshName: Schema.optionalKey(SshName),
  purpose: Schema.NullOr(replyName(MachinePurpose)),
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
  codingAgents: Schema.optionalKey(Schema.NullOr(Schema.Array(CodingAgentProgram))),
});
export type VisibleMachine = typeof VisibleMachine.Type;
