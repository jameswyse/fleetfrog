import { Schema, SchemaGetter, Struct } from "effect";

import { FilesystemDisk } from "../domain/disk.ts";
import { SystemUsage } from "../domain/machine.ts";

const UsageFromAgent1_0 = Schema.Struct({
  ...Struct.omit(SystemUsage.fields, ["disks"]),
  disk: Schema.NullOr(Schema.Struct(Struct.omit(FilesystemDisk.fields, ["name", "holdsHome"]))),
}).pipe(
  Schema.decodeTo(Schema.toType(SystemUsage), {
    decode: SchemaGetter.transform(({ disk, ...usage }) => ({
      ...usage,
      disks: disk === null ? [] : [{ name: "Disk", holdsHome: true, ...disk }],
    })),
    encode: SchemaGetter.forbidden(() => "The hub never sends usage to an agent"),
  }),
);

export const ReportedUsage = Schema.Union([SystemUsage, UsageFromAgent1_0]);
