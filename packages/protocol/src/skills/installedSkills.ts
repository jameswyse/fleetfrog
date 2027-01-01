import { Schema } from "effect";

import { MachineId } from "../domain/machine.ts";
import { ReportedList, ReportedText } from "../domain/reported.ts";
import { ItemName, maximumSetItems, SkillItem, SkillVersion } from "./skillSet.ts";

export const WantedSkills = Schema.Struct({
  version: SkillVersion.fields.number,
  checksum: SkillVersion.fields.checksum,
});
export type WantedSkills = typeof WantedSkills.Type;

const { name, checksum, files } = SkillItem.fields;

export const mostReportedFiles = 100;
const ReportedFiles = ReportedList(ReportedText, mostReportedFiles);

export const SkillList = Schema.Struct({
  ...WantedSkills.fields,
  items: Schema.Array(Schema.Struct({ name, checksum, files })),
});
export type SkillList = typeof SkillList.Type;

export const InstalledState = Schema.TaggedUnion({
  Installed: {},
  Edited: { files: ReportedFiles },
  InTheWay: { paths: ReportedFiles },
  Failed: { message: ReportedText },
});
export type InstalledState = typeof InstalledState.Type;

export const InstalledItem = Schema.Struct({
  name: ItemName,
  installed: Schema.NullOr(checksum),
  state: InstalledState,
  extras: ReportedFiles,
  unlinked: ReportedFiles,
});
export type InstalledItem = typeof InstalledItem.Type;

export const InstalledSkills = Schema.Struct({
  ...WantedSkills.fields,
  items: ReportedList(InstalledItem, maximumSetItems),
  overrides: ReportedFiles,
});
export type InstalledSkills = typeof InstalledSkills.Type;

export const MachineSkills = Schema.Struct({
  machineId: MachineId,
  report: Schema.toType(InstalledSkills),
  checkedAt: Schema.DateTimeUtcFromString,
});
export type MachineSkills = typeof MachineSkills.Type;

export const OwnedMachineSkills = Schema.Struct({
  machines: Schema.Array(MachineId),
  reports: Schema.Array(MachineSkills),
});
export type OwnedMachineSkills = typeof OwnedMachineSkills.Type;
