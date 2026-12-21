import { assert, test } from "ubqtest";

import { agentInstallCommand } from "./agentInstaller.ts";

test("pairing pins both the installer and the binary to the hub release", () => {
  assert.equal(
    agentInstallCommand("1.2.3"),
    `sh -c 'installer=$(curl -fsSL https://github.com/jameswyse/fleetfrog/releases/download/v1.2.3/install.sh) && FLEETFROG_VERSION=1.2.3 sh -c "$installer"'`,
  );
});

test("pairing never puts a pre-v1 or malformed version into a shell command", () => {
  assert.equal(agentInstallCommand("0.9.0"), null);
  assert.equal(agentInstallCommand("1.0.0; echo unexpected"), null);
});
