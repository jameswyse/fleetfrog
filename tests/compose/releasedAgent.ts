import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { compareVersions } from "../../packages/protocol/src/domain/agentUpdate.ts";

const operatingSystem = process.platform === "darwin" ? "macos" : "linux";
const processor = process.arch === "arm64" ? "aarch64" : "x86_64";

const releaseFile = (version: string, name: string) =>
  `https://github.com/jameswyse/fleetfrog/releases/download/v${version}/${name}`;

export function releaseBefore(version: string) {
  const changelog = readFileSync(new URL("../../apps/agent/CHANGELOG.md", import.meta.url), "utf8");

  const releases = Array.from(
    changelog.matchAll(/^## (\d+\.\d+\.\d+)$/gmu),
    ([, release = ""]) => release,
  );

  const earlier = releases.find((release) => compareVersions(release, version) < 0);

  assert(earlier !== undefined, `The agent's changelog lists nothing before ${version}`);

  return earlier;
}

export async function isReleased(version: string) {
  const { status } = await fetch(releaseFile(version, "SHA256SUMS"), { method: "HEAD" });
  assert(status === 200 || status === 404, `GitHub answered ${status} for FleetFrog ${version}`);

  return status === 200;
}

export async function installReleasedAgent(version: string, executable: string) {
  const response = await fetch(releaseFile(version, `fleetfrog-${operatingSystem}-${processor}`));
  assert(response.ok, `GitHub answered ${response.status} for the ${version} agent`);

  const binary = await response.bytes();
  mkdirSync(path.dirname(executable), { recursive: true });
  rmSync(executable, { force: true });
  writeFileSync(executable, binary, { mode: 0o755 });
}
