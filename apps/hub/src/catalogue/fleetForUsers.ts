import type { FleetParts } from "@fleetfrog/protocol/domain/buildFleet";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

function withoutLibraryFolders(machine: Machine): Machine {
  const { connection } = machine;

  return {
    ...machine,
    ...(machine.libraryFolders && { libraryFolders: [] }),
    ...(connection._tag === "Online" &&
      connection.capabilities.libraryFolders && {
        connection: {
          ...connection,
          capabilities: { ...connection.capabilities, libraryFolders: [] },
        },
      }),
  };
}

export function fleetForUsers(fleet: FleetParts): FleetParts {
  return {
    ...fleet,
    prices: [],
    machines: new Map(
      [...fleet.machines].map(([id, { machine, checkouts }]) => [
        id,
        {
          machine: withoutLibraryFolders({ ...machine, trash: [], tailscale: null }),
          checkouts: new Map(
            [...checkouts].filter(([, { placement }]) => placement._tag !== "Archive"),
          ),
        },
      ]),
    ),
  };
}
