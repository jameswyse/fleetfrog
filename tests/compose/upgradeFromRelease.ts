import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { lastTwoReleases } from "./releasedAgent.ts";

const [image] = process.argv.slice(2);

if (image === undefined) {
  throw new Error("Name the new hub image, such as pnpm test:compose:release fleetfrog-hub:test.");
}

const { latest } = await lastTwoReleases();
const repository = "https://github.com/jameswyse/fleetfrog.git";
const releasedImage = `ghcr.io/jameswyse/fleetfrog-hub:${latest}`;
const directory = mkdtempSync(path.join(tmpdir(), "fleetfrog-release-"));
const checkout = path.join(directory, "checkout");
const upgradeTest = fileURLToPath(new URL("upgrade.ts", import.meta.url));

const run = (command: string, ...arguments_: readonly string[]) =>
  execFileSync(command, arguments_, { stdio: "inherit" });

process.stdout.write(`Upgrading from the published ${latest}\n`);

try {
  run("git", "init", "--quiet", checkout);
  run("git", "-C", checkout, "fetch", "--quiet", "--depth=1", repository, `refs/tags/v${latest}`);
  run("git", "-C", checkout, "checkout", "--quiet", "FETCH_HEAD");
  run("pnpm", "--dir", checkout, "install", "--frozen-lockfile");
  run(process.execPath, upgradeTest, "--go-back", image, releasedImage, checkout);
} finally {
  rmSync(directory, { recursive: true });
}
