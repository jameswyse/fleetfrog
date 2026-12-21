const releaseVersion: unknown = import.meta.env.VITE_FLEETFROG_RELEASE_VERSION;
const versionPattern = /^\d+\.\d+\.\d+$/;

export function agentInstallCommand(version: string) {
  if (version !== releaseVersion || !versionPattern.test(version)) {
    return null;
  }

  return `curl -fsSL https://github.com/jameswyse/fleetfrog/releases/download/v${version}/install.sh | FLEETFROG_VERSION=${version} sh`;
}
