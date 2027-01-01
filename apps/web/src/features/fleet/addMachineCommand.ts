import { compareVersions } from "@fleetfrog/protocol/domain/agentUpdate";

import type { Platform } from "@fleetfrog/protocol/domain/machine";

const releasePattern = /^[1-9]\d*\.\d+\.\d+$/;
const releases = "https://github.com/jameswyse/fleetfrog/releases/download";

export function isRelease(version: string) {
  return releasePattern.test(version);
}

export function macAppDownload(version: string) {
  return isRelease(version) && compareVersions(version, "2.0.0") >= 0
    ? `${releases}/v${version}/FleetFrog.dmg`
    : null;
}

export function addWindowsCommand(version: string, pairingString: string) {
  const install = `.\\fleetfrog.exe agent install ${pairingString}`;

  if (!isRelease(version)) {
    return install;
  }

  const architecture =
    "$(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') {'aarch64'} else {'x86_64'})";

  const noDownload = `'Could not download the Windows agent for FleetFrog ${version}. If the error is 404, that version has no Windows agent. Update your hub, then create a new code.'`;

  return `cd ~; curl.exe -fLo fleetfrog.exe ${releases}/v${version}/fleetfrog-windows-${architecture}.exe; if ($?) { ${install} } else { ${noDownload} }`;
}

export function addMachineCommand(
  version: string,
  pairingString: string,
  platform: Platform | null,
) {
  if (platform === "windows") {
    return addWindowsCommand(version, pairingString);
  }

  return isRelease(version)
    ? `sh -c 'installer=$(curl -fsSL ${releases}/v${version}/install.sh) && FLEETFROG_VERSION=${version} sh -c "$installer" sh ${pairingString}'`
    : `fleetfrog agent pair ${pairingString} && fleetfrog agent install`;
}
