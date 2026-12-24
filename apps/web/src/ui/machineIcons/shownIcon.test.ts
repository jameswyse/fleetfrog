import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { shownIcon } from "./shownIcon.ts";

import type { MachineInfo, SystemInfo } from "@fleetfrog/protocol/domain/machine";

const system: SystemInfo = {
  os: "",
  model: null,
  kind: null,
  hypervisor: null,
  architecture: "",
  cpu: { model: "", cores: 1 },
  memoryBytes: 1,
  bootedAt: DateTime.makeUnsafe(0),
  versions: { git: null },
};

function info(platform: MachineInfo["platform"], details: Partial<SystemInfo>): MachineInfo {
  return {
    hostname: "machine",
    prettyName: null,
    platform,
    homeDirectory: "/",
    agentVersion: "1.0.0",
    agentRuntime: "rust",
    githubCli: { _tag: "Unavailable", reason: "" },
    system: { ...system, ...details },
  };
}

const model = (name: string) => ({ model: { name, detail: null } });

const hardware = [
  [info("darwin", model("MacBook Pro")), "macbook"],
  [info("darwin", model("Mac Pro")), "mac-pro"],
  [info("darwin", { kind: "mac-studio" }), "mac-studio"],
  [info("linux", { kind: "laptop" }), "laptop"],
  [info("linux", { kind: "cloud", hypervisor: "KVM" }), "vm"],
  [info("linux", { kind: "cloud", hypervisor: "Amazon EC2" }), "cloud"],
  [info("linux", model("Raspberry Pi 5 Model B Rev 1.0")), "sbc"],
  [info("linux", {}), "server"],
] as const;

test("a machine without a chosen icon gets the drawing for its hardware", () => {
  assert.deepEqual(
    hardware.map(([machine]) => shownIcon({ customIcon: null, info: machine })),
    hardware.map(([, name]) => ({ _tag: "Device" as const, name })),
  );
});

test("a chosen icon this version doesn't have falls back to the hardware's drawing", () => {
  const laptop = info("linux", { kind: "laptop" });

  for (const _tag of ["Device", "Logo"] as const) {
    assert.deepEqual(
      shownIcon({ customIcon: { _tag, name: "from-another-version" }, info: laptop }),
      { _tag: "Device", name: "laptop" },
    );
  }
});
