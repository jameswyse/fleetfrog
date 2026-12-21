const versionPattern = /^[1-9]\d*\.\d+\.\d+$/;

export function agentInstallCommand(version: string) {
  if (!versionPattern.test(version)) {
    return null;
  }

  return `sh -c 'installer=$(curl -fsSL https://github.com/jameswyse/fleetfrog/releases/download/v${version}/install.sh) && FLEETFROG_VERSION=${version} sh -c "$installer"'`;
}
