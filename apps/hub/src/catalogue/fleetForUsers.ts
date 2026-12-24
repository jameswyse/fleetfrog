import type { FleetParts } from "@fleetfrog/protocol/domain/buildFleet";

export function fleetForUsers(fleet: FleetParts): FleetParts {
  return {
    ...fleet,
    machines: new Map(
      [...fleet.machines].map(([id, { machine, checkouts }]) => [
        id,
        {
          machine: { ...machine, trash: [], usage: null, diskFigure: { _tag: "AllDisks" } },
          checkouts: new Map(
            [...checkouts].filter(([, { placement }]) => placement._tag !== "Archive"),
          ),
        },
      ]),
    ),
  };
}
