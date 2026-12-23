import { Schema } from "effect";

import { UploadedImage } from "./uploadedImage.ts";

export const IconName = Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,64}$/u));

const named = {
  Device: { name: IconName },
  Symbol: { name: IconName },
  Logo: { name: IconName },
};

export const NamedMachineIcon = Schema.TaggedUnion(named);

export const MachineIcon = Schema.TaggedUnion({ ...named, Image: { id: Schema.String } });
export type MachineIcon = typeof MachineIcon.Type;

export const MachineIconChoice = Schema.TaggedUnion({
  ...named,
  Upload: { image: UploadedImage },
});
export type MachineIconChoice = typeof MachineIconChoice.Type;
