import type { MachineRecord } from "./machineStore.ts";

export function searchedFolders({
  features,
  discoveryRoots,
  archiveFolder,
}: Pick<MachineRecord, "features" | "discoveryRoots" | "archiveFolder">): Pick<
  MachineRecord,
  "discoveryRoots" | "archiveFolder"
> {
  return features.repositories
    ? { discoveryRoots, archiveFolder }
    : { discoveryRoots: [], archiveFolder: null };
}
