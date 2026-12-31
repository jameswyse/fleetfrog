import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export const repositoriesOffOnMachine =
  "Repositories is turned off on the machine. Run fleetfrog agent allow repositories there first.";

export const turnOnRepositories = (machine: Machine) =>
  machine.allowsRepositories === false
    ? repositoriesOffOnMachine
    : `Turn on Repositories for ${machineLabel(machine)} in the dashboard first.`;
