import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assert, test } from "ubqtest";

import { addMachineCommand } from "./addMachineCommand.ts";

function runCommand(download: string) {
  using bin = mkdtempDisposableSync(join(tmpdir(), "pair-"));
  symlinkSync("/bin/sh", join(bin.path, "sh"));
  writeFileSync(join(bin.path, "curl"), `#!/bin/sh\n${download}\n`, { mode: 0o755 });

  return spawnSync("sh", ["-c", addMachineCommand("1.2.3", "ffp1_code", null)], {
    env: { PATH: bin.path },
    encoding: "utf8",
  });
}

test("adding a machine installs the hub's own release and passes the code", () => {
  const result = runCommand(`echo "$2" >&2; echo 'echo "$FLEETFROG_VERSION $1"'`);
  assert.equal(result.status, 0);
  assert.equal(
    result.stderr.trim(),
    "https://github.com/jameswyse/fleetfrog/releases/download/v1.2.3/install.sh",
  );
  assert.equal(result.stdout.trim(), "1.2.3 ffp1_code");
});

test("a failed download stops the command without running a partial installer", () => {
  const result = runCommand(`echo 'echo started'; exit 18`);
  assert.equal(result.status, 18);
  assert.equal(result.stdout, "");
});

test("a Windows PC downloads the hub's own release for its processor, then installs it", () => {
  assert.equal(
    addMachineCommand("1.2.3", "ffp1_code", "windows"),
    "cd ~; curl.exe -fLo fleetfrog.exe https://github.com/jameswyse/fleetfrog/releases/download/v1.2.3/fleetfrog-windows-$(if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') {'aarch64'} else {'x86_64'}).exe; if ($?) { .\\fleetfrog.exe agent install ffp1_code } else { 'Could not download the Windows agent for FleetFrog 1.2.3. If the error is 404, that version has no Windows agent. Update your hub, then create a new code.' }",
  );
});

test("adding a machine never puts a pre-v1 or malformed version into a shell command", () => {
  for (const version of ["0.9.0", "1.0.0; echo unexpected"]) {
    assert.equal(
      addMachineCommand(version, "ffp1_code", null),
      "fleetfrog agent pair ffp1_code && fleetfrog agent install",
    );
    assert.equal(
      addMachineCommand(version, "ffp1_code", "windows"),
      ".\\fleetfrog.exe agent install ffp1_code",
    );
  }
});
