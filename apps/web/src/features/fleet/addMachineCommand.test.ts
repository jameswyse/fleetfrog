import { assert, test } from "ubqtest";

import { addMachineCommand } from "./addMachineCommand.ts";

test("adding a machine installs the hub's own release", () => {
  assert.equal(
    addMachineCommand("1.2.3", "ffp1_code"),
    "curl -fsSL https://github.com/jameswyse/fleetfrog/releases/download/v1.2.3/install.sh | FLEETFROG_VERSION=1.2.3 sh -s -- ffp1_code",
  );
});

test("adding a machine never puts a pre-v1 or malformed version into a shell command", () => {
  for (const version of ["0.9.0", "1.0.0; echo unexpected"]) {
    assert.equal(
      addMachineCommand(version, "ffp1_code"),
      "fleetfrog pair ffp1_code && fleetfrog service install",
    );
  }
});
