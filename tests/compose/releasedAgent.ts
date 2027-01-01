import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const changelog = new URL("../../apps/agent/CHANGELOG.md", import.meta.url);
const installer = fileURLToPath(new URL("../../scripts/release/install.sh", import.meta.url));

async function isReleased(version: string) {
  const { status } = await fetch(
    `https://github.com/jameswyse/fleetfrog/releases/download/v${version}/SHA256SUMS`,
    { method: "HEAD" },
  );

  assert(status === 200 || status === 404, `GitHub answered ${status} for FleetFrog ${version}`);

  return status === 200;
}

export async function lastTwoReleases() {
  const versions = Array.from(
    readFileSync(changelog, "utf8").matchAll(/^## (\d+\.\d+\.\d+)$/gmu),
    ([, version = ""]) => version,
  );

  const [newest = ""] = versions;
  const [latest, previous] = (await isReleased(newest)) ? versions : versions.slice(1);
  assert(latest !== undefined && previous !== undefined, "The changelog needs two releases");

  return { latest, previous };
}

export function installReleasedAgent(version: string, directory: string, config: string) {
  if (process.platform === "darwin") {
    const agent = path.join(directory, "fleetfrog");
    const release = `https://github.com/jameswyse/fleetfrog/releases/download/v${version}`;

    execFileSync("curl", ["-fsSL", "-o", agent, `${release}/fleetfrog-macos-aarch64`]);
    chmodSync(agent, 0o755);

    return;
  }

  execFileSync("sh", [installer], {
    env: {
      ...process.env,
      FLEETFROG_INSTANCE: "dev",
      FLEETFROG_CONFIG_DIR: config,
      FLEETFROG_VERSION: version,
      FLEETFROG_INSTALL_DIR: directory,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
}
