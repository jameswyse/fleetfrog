import type { Platform } from "@fleetfrog/protocol/domain/machine";

const releasePattern = /^[1-9]\d*\.\d+\.\d+$/;

export function isRelease(version: string) {
  return releasePattern.test(version);
}

export function addMachineCommand(
  version: string,
  pairingString: string,
  platform: Platform | null,
) {
  if (platform === "windows") {
    return `.\\fleetfrog.exe agent install ${pairingString}`;
  }

  return isRelease(version)
    ? `sh -c 'installer=$(curl -fsSL https://github.com/jameswyse/fleetfrog/releases/download/v${version}/install.sh) && FLEETFROG_VERSION=${version} sh -c "$installer" sh ${pairingString}'`
    : `fleetfrog agent pair ${pairingString} && fleetfrog agent install`;
}
