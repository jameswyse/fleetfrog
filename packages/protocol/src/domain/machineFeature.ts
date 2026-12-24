import { Schema } from "effect";

export const MachineFeature = Schema.Literals(["repositories", "sessions"]);
export type MachineFeature = typeof MachineFeature.Type;

export const MachineFeatures = Schema.Struct({
  repositories: Schema.Boolean,
  sessions: Schema.Boolean,
});
export type MachineFeatures = typeof MachineFeatures.Type;

export const MachinePurpose = Schema.Literals([
  "development",
  "server",
  "storage",
  "network",
  "virtualization",
]);
export type MachinePurpose = typeof MachinePurpose.Type;

export function suggestedFeatures(purpose: MachinePurpose | null): MachineFeatures {
  const enabled = purpose === null || purpose === "development";

  return { repositories: enabled, sessions: enabled };
}

export function machinesWith<
  Feature extends MachineFeature,
  Machine extends { readonly features: MachineFeatures },
>(
  machines: ReadonlyArray<Machine>,
  feature: Feature,
): ReadonlyArray<Machine & { readonly features: Readonly<Record<Feature, true>> }> {
  return machines.filter(
    (machine): machine is Machine & { readonly features: Readonly<Record<Feature, true>> } =>
      machine.features[feature],
  );
}
