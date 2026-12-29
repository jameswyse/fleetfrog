import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import {
  checkCloneDestination,
  checkFolderPath,
  cloneSource,
  isWithin,
  suggestCloneDestination,
} from "./cloneDestination.ts";
import { MachineId } from "./machine.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

import type { Checkout } from "./checkout.ts";
import type { Machine, Repository } from "./fleet.ts";

const now = DateTime.makeUnsafe("2026-09-26T00:00:00Z");

function machine(options: {
  readonly id: string;
  readonly home: string;
  readonly roots: ReadonlyArray<string>;
}) {
  return {
    id: MachineId.make(options.id),
    info: {
      hostname: options.id,
      prettyName: null,
      platform: "linux",
      homeDirectory: options.home,
      agentVersion: "0.0.0",
      agentRuntime: "node",
      githubCli: { _tag: "Unavailable", reason: "" },
      system: null,
    },
    customName: null,
    customIcon: null,
    groupId: null,
    connection: { _tag: "Offline", lastSeenAt: null },
    discoveryRoots: options.roots.map((path) => ({ path, status: "Folder" })),
    lastDiscoveryAt: null,
    lastStatusAt: null,
    pairedAt: now,
    usage: null,
    includeInFleetStats: true,
    diskFigure: { _tag: "AllDisks" },
    archiveFolder: null,
    archiveFolderStatus: null,
    update: null,
    purpose: null,
    links: [],
    features: { repositories: true, sessions: true },
    sessionCollection: [],
    t3CodeVersion: null,
    codingAgents: null,
    tailscale: null,
    trash: [],
  } satisfies Machine;
}

function checkout(path: string, worktree: Checkout["worktree"] = { _tag: "Main" }) {
  return {
    path,
    identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
    originUrl: "git@github.com:acme/shop.git",
    directoryName: "shop",
    worktree,
    placement: { _tag: "Repositories" },
    status: { _tag: "Failed", message: "" },
    github: null,
    scannedAt: now,
  } satisfies Checkout;
}

const studio = machine({
  id: "11111111-1111-4111-8111-111111111111",
  home: "/Users/james",
  roots: ["~/Projects"],
});

const laptop = machine({
  id: "22222222-2222-4222-8222-222222222222",
  home: "/home/james",
  roots: ["~/Code", "~/Projects"],
});

function repositoryAt(...checkouts: ReadonlyArray<Checkout>) {
  return {
    key: RepositoryKey.make("remote:github.com/acme/shop"),
    identity: { _tag: "Remote", host: "github.com", path: "acme/shop" },
    name: "shop",
    label: "shop",
    checkouts: checkouts.map((entry) => ({ machineId: studio.id, checkout: entry })),
  } satisfies Repository;
}

describe("cloneSource", () => {
  const reportedFrom = (...urls: ReadonlyArray<string | null>) =>
    repositoryAt(
      ...urls.map((originUrl, index) => ({
        ...checkout(`/home/james/Code/shop-${index}`),
        originUrl,
      })),
    );

  test("takes the address most copies use, over HTTPS or SSH", () => {
    const https = "https://github.com/acme/shop.git";
    const ssh = "git@github.com:acme/shop.git";

    assert.equal(cloneSource(reportedFrom(https, ssh, null, ssh)), ssh);
    assert.equal(cloneSource(reportedFrom(null)), undefined);
  });

  test("leaves out an address that leads to another repository", () => {
    const elsewhere = "https://github.com.example.test/acme/shop.git";
    const real = "git@github.com:Acme/shop.git";

    assert.equal(cloneSource(reportedFrom(elsewhere, elsewhere, real)), real);
    assert.equal(cloneSource(reportedFrom(elsewhere)), undefined);
  });
});

describe("suggestCloneDestination", () => {
  test("mirrors another machine's path relative to home when a discovery folder holds it", () => {
    const suggestion = suggestCloneDestination({
      repository: repositoryAt(checkout("/Users/james/Projects/shop")),
      target: laptop,
      machines: [studio, laptop],
      occupied: new Set(),
    });

    assert.equal(suggestion?.destination, "~/Projects/shop");
    assert.equal(suggestion?.root.path, "~/Projects");
  });

  test("falls back to the default folder when the mirrored path is outside every folder", () => {
    const suggestion = suggestCloneDestination({
      repository: repositoryAt(checkout("/Users/james/work/shop")),
      target: laptop,
      machines: [studio, laptop],
      occupied: new Set(),
    });

    assert.equal(suggestion?.destination, "~/Code/shop");
  });

  test("falls back to the default folder when something already occupies the mirrored path", () => {
    const suggestion = suggestCloneDestination({
      repository: repositoryAt(checkout("/Users/james/Projects/shop")),
      target: laptop,
      machines: [studio, laptop],
      occupied: new Set(["/home/james/Projects/shop"]),
    });

    assert.equal(suggestion?.destination, "~/Code/shop");
  });

  test("ignores linked worktrees, which are not where the repository lives", () => {
    const suggestion = suggestCloneDestination({
      repository: repositoryAt(
        checkout("/Users/james/Projects/shop-feature", {
          _tag: "Linked",
          mainPath: "/Users/james/elsewhere/shop",
        }),
      ),
      target: laptop,
      machines: [studio, laptop],
      occupied: new Set(),
    });

    assert.equal(suggestion?.destination, "~/Code/shop");
  });

  test("has no suggestion for a machine without discovery folders", () => {
    assert.equal(
      suggestCloneDestination({
        repository: repositoryAt(checkout("/Users/james/Projects/shop")),
        target: { ...laptop, discoveryRoots: [] },
        machines: [studio, laptop],
        occupied: new Set(),
      }),
      null,
    );
  });
});

describe("checkCloneDestination", () => {
  const check = (destination: string) =>
    checkCloneDestination({
      destination,
      home: "/home/james",
      roots: ["~/Code", "/srv/git/"],
      archive: "~/Code/Archive",
    })._tag;

  test("accepts paths strictly inside a discovery folder", () => {
    assert.deepEqual(
      checkCloneDestination({
        archive: null,
        destination: "~/Code/shop/",
        home: "/home/james",
        roots: ["~/Code"],
      }),
      { _tag: "Valid", path: "/home/james/Code/shop", root: "~/Code" },
    );
    assert.equal(check("/srv/git/shop"), "Valid");
  });

  test("rejects the folder itself, paths outside it and paths that only share a prefix", () => {
    assert.equal(check("~/Code"), "OutsideRoots");
    assert.equal(check("~/Codes/shop"), "OutsideRoots");
    assert.equal(check("/tmp/shop"), "OutsideRoots");
  });

  test("rejects hidden, relative and dot segments anywhere in the path", () => {
    assert.equal(check("~/Code/.config/autostart"), "Hidden");
    assert.equal(check("~/Code/../.ssh/shop"), "Hidden");
    assert.equal(check("~/Code//shop"), "Hidden");
    assert.equal(check("Code/shop"), "NotAbsolute");
  });

  test("rejects the Archive folder inside a discovery folder", () => {
    assert.equal(check("~/Code/Archive/shop"), "InArchive");
    assert.equal(check("~/Code/Archived/shop"), "Valid");
  });
});

describe("checkFolderPath", () => {
  test("expands a repository folder against home, spaces and all, and refuses hidden ones", () => {
    assert.deepEqual(checkFolderPath({ path: " ~/Other Projects/ ", home: "/Users/sam" }), {
      _tag: "Valid",
      path: "/Users/sam/Other Projects",
    });
    assert.equal(checkFolderPath({ path: "~/.local/code", home: "/Users/sam" })._tag, "Hidden");
  });
});

describe("isWithin", () => {
  test("covers the folder and everything below it, but not a sibling sharing its prefix", () => {
    assert.equal(isWithin("/Users/sam/Code", "/Users/sam/Code/"), true);
    assert.equal(isWithin("/Users/sam/Code/acme/shop", "/Users/sam/Code"), true);
    assert.equal(isWithin("/Users/sam/CodeArchive/shop", "/Users/sam/Code"), false);
  });
});
