import { Schema } from "effect";

import { GroupColor } from "./groupColor.ts";
import { IconName } from "./machineIcon.ts";

export const MachineGroupId = Schema.String.pipe(
  Schema.check(Schema.isUUID()),
  Schema.brand("MachineGroupId"),
);
export type MachineGroupId = typeof MachineGroupId.Type;

export const maximumMachineGroupNameLength = 60;

export const MachineGroup = Schema.Struct({
  id: MachineGroupId,
  name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(maximumMachineGroupNameLength)),
  color: Schema.NullOr(GroupColor),
  icon: Schema.NullOr(IconName),
});
export type MachineGroup = typeof MachineGroup.Type;
