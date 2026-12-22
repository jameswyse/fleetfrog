import { Schema } from "effect";

import { GroupColor, GroupName } from "./group.ts";
import { IconName } from "./machineIcon.ts";

export const MachineGroupId = Schema.String.pipe(
  Schema.check(Schema.isUUID()),
  Schema.brand("MachineGroupId"),
);
export type MachineGroupId = typeof MachineGroupId.Type;

export const MachineGroup = Schema.Struct({
  id: MachineGroupId,
  name: GroupName,
  color: Schema.NullOr(GroupColor),
  icon: Schema.NullOr(IconName),
});
export type MachineGroup = typeof MachineGroup.Type;
