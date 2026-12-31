const releasePattern = /^[1-9]\d*\.\d+\.\d+$/;

export function isRelease(version: string) {
  return releasePattern.test(version);
}

export function addMachineCommand(version: string, pairingString: string) {
  return isRelease(version)
    ? `sh -c 'installer=$(curl -fsSL https://github.com/jameswyse/fleetfrog/releases/download/v${version}/install.sh) && FLEETFROG_VERSION=${version} sh -c "$installer" sh ${pairingString}'`
    : `fleetfrog agent pair ${pairingString} && fleetfrog agent install`;
}

export const pairWindowsCommand = (pairingString: string) =>
  `.\\fleetfrog.exe agent pair ${pairingString}`;
