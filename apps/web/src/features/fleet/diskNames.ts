import type { Disk } from "@fleetfrog/protocol/domain/disk";

export const diskLabel = ({ name }: Pick<Disk, "name">) => (name === "/" ? "Root" : name);

export function describeDiskPlace(disk: Pick<Disk, "name">) {
  return disk.name.startsWith("/")
    ? { label: disk.name.split("/").findLast(Boolean) ?? diskLabel(disk), mountedAt: disk.name }
    : { label: disk.name, mountedAt: null };
}
