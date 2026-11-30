import { assert, describe, test } from "ubqtest";

import {
  kindFromAppleName,
  kindFromFirmware,
  parseGitVersion,
  parseHypervisor,
  parseOsRelease,
  parseProductName,
  parseVmStat,
  parseImportantCapacity,
} from "./systemInfo.ts";

describe("system info parsing", () => {
  test("reads the distribution's pretty name, quoted or not", () => {
    assert.equal(
      parseOsRelease('NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 26.04 LTS"\nID=ubuntu\n'),
      "Ubuntu 26.04 LTS",
    );
    assert.equal(parseOsRelease("PRETTY_NAME=Arch Linux\n"), "Arch Linux");
    assert.equal(parseOsRelease("NAME=Alpine\n"), null);
  });

  test("reads Git's version number, including platform suffixes", () => {
    assert.equal(parseGitVersion("git version 2.53.0\n"), "2.53.0");
    assert.equal(parseGitVersion("git version 2.50.1 (Apple Git-155)\n"), "2.50.1");
    assert.equal(parseGitVersion("command not found"), null);
  });

  test("splits the Mac's model name from its detail, as About This Mac shows them", () => {
    assert.deepEqual(
      parseProductName('  | |   "product-name" = <"MacBook Pro (13-inch, M1, 2020)">\n'),
      { name: "MacBook Pro", detail: "13-inch, M1, 2020" },
    );
    assert.deepEqual(parseProductName('"product-name" = <"Mac mini (2024)">'), {
      name: "Mac mini",
      detail: "2024",
    });
    assert.deepEqual(parseProductName('"product-name" = <"Virtual Mac">'), {
      name: "Virtual Mac",
      detail: null,
    });
    assert.equal(parseProductName(""), null);
  });

  test("reads a Mac's kind from its marketing name or model identifier", () => {
    assert.equal(kindFromAppleName("Mac mini"), "mac-mini");
    assert.equal(kindFromAppleName("Macmini8,1"), "mac-mini");
    assert.equal(kindFromAppleName("Mac Studio"), "mac-studio");
    assert.equal(kindFromAppleName("MacBook Pro"), "laptop");
    assert.equal(kindFromAppleName("iMac"), "desktop");
    assert.equal(kindFromAppleName("Virtual Mac"), null);
  });

  test("reads a Linux machine's kind from its firmware, with any virtual machine as a cloud VM", () => {
    const firmware = { chassisType: null, vendor: null, product: null };

    assert.equal(
      kindFromFirmware({
        ...firmware,
        vendor: "QEMU",
        product: "Standard PC (i440FX + PIIX, 1996)",
      }),
      "cloud",
    );
    assert.equal(
      kindFromFirmware({
        ...firmware,
        vendor: "Microsoft Corporation",
        product: "Virtual Machine",
      }),
      "cloud",
    );
    assert.equal(
      kindFromFirmware({ chassisType: "9", vendor: "Microsoft Corporation", product: "Surface" }),
      "laptop",
    );
    assert.equal(
      kindFromFirmware({ ...firmware, chassisType: "23", vendor: "Dell Inc." }),
      "server",
    );
    assert.equal(kindFromFirmware({ ...firmware, product: "MacBookAir10,1" }), "laptop");
    assert.equal(kindFromFirmware({ ...firmware, chassisType: "12" }), null);
  });

  test("names the hypervisor, or none on a physical machine", () => {
    assert.equal(parseHypervisor("kvm\n"), "KVM");
    assert.equal(parseHypervisor("microsoft\n"), "Hyper-V");
    assert.equal(parseHypervisor("acrn\n"), "acrn");
    assert.equal(parseHypervisor("none\n"), null);
  });

  test("counts app, wired and compressed memory from vm_stat, leaving out caches", () => {
    const output = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                                     7022.",
      "Pages active:                                 379324.",
      "Pages inactive:                               381784.",
      "Pages wired down:                             153098.",
      "Pages purgeable:                               13391.",
      '"Translation faults":                     2229674483.',
      "File-backed pages:                            363324.",
      "Anonymous pages:                              398384.",
      "Pages occupied by compressor:                  93297.",
    ].join("\n");

    assert.equal(parseVmStat(output), 631_388 * 16_384);
    assert.equal(parseVmStat("Pages free: 12."), null);
  });

  test("reads the capacity macOS frees for important use", () => {
    assert.equal(parseImportantCapacity("48079333913\n"), 48_079_333_913);
    assert.equal(parseImportantCapacity("\n"), null);
    assert.equal(parseImportantCapacity("undefined\n"), null);
  });
});
