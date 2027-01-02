import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import type { Operation } from "@fleetfrog/protocol/domain/checkout";
import type { MachineKind, NetworkLink, Platform } from "@fleetfrog/protocol/domain/machine";
import type { MachineFeatures, MachinePurpose } from "@fleetfrog/protocol/domain/machineFeature";
import type { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";

export type DemoMachineKey =
  | "macbook"
  | "studio"
  | "workstation"
  | "homelab"
  | "devbox"
  | "nas"
  | "dns-primary"
  | "dns-backup";

type DemoRoot = "repositories" | "work";

export interface DemoMachine {
  readonly key: DemoMachineKey;
  readonly hostname: string;
  readonly prettyName: string | null;
  readonly platform: Platform;
  readonly purpose: MachinePurpose;
  readonly features: MachineFeatures;
  readonly kind: MachineKind;
  readonly os: string;
  readonly model: { readonly name: string; readonly detail: string | null } | null;
  readonly hypervisor: string | null;
  readonly architecture: string;
  readonly cpu: { readonly model: string; readonly cores: number };
  readonly memoryGiB: number;
  readonly disks: ReadonlyArray<{
    readonly name: string;
    readonly totalGiB: number;
    readonly freeGiB: number;
    readonly purgeableGiB?: number;
    readonly growthGiBPerDay?: number;
  }>;
  readonly memoryUsedGiB: number;
  readonly networkLink: NetworkLink;
  readonly load: number;
  readonly bootedDaysAgo: number;
  readonly pairedDaysAgo: number;
  readonly home: string;
  readonly roots: Readonly<Record<DemoRoot, string>>;
  readonly archive: string | null;
  readonly gitVersion: string;
  readonly trash: ReadonlyArray<DemoTrashedCheckout>;
}

interface DemoTrashedCheckout {
  readonly remote: DemoRemote;
  readonly folder: string;
  readonly branch: string;
  readonly subject: string;
  readonly committedDaysAgo: number;
  readonly trashedDaysAgo: number;
  readonly sizeMiB: number;
}

export type DemoRemote =
  | { readonly _tag: "Remote"; readonly host: string; readonly path: string }
  | { readonly _tag: "Local"; readonly rootCommit: string };

export interface DemoBranch {
  readonly name: string;
  readonly commits: ReadonlyArray<string>;
  readonly minutesAgo: number;
  readonly unpushed?: number;
  readonly behind?: number;
  readonly upstream?: "Tracking" | "None" | "Gone";
  readonly merged?: boolean;
}

interface DemoWorktree {
  readonly folder: string;
  readonly branch: DemoBranch;
  readonly changes?: ReadonlyArray<string>;
}

export interface DemoCheckout {
  readonly branch?: DemoBranch;
  readonly branches?: ReadonlyArray<DemoBranch>;
  readonly behind?: number;
  readonly unfetched?: number;
  readonly unpushed?: ReadonlyArray<string>;
  readonly changes?: ReadonlyArray<string>;
  readonly stashes?: ReadonlyArray<string>;
  readonly operation?: Operation;
  readonly worktrees?: ReadonlyArray<DemoWorktree>;
  readonly fetchedMinutesAgo?: number;
  readonly archivedDaysAgo?: number;
  readonly deletedBranches?: ReadonlyArray<{ readonly name: string; readonly daysAgo: number }>;
  readonly droppedStashes?: ReadonlyArray<{ readonly message: string; readonly daysAgo: number }>;
}

interface DemoPullRequest {
  readonly number: number;
  readonly title: string;
  readonly branch: string;
  readonly draft?: boolean;
  readonly merged?: boolean;
}

export interface DemoRepository {
  readonly key: string;
  readonly remote: DemoRemote;
  readonly folder: string;
  readonly root: DemoRoot;
  readonly defaultBranch: string;
  readonly history: ReadonlyArray<string>;
  readonly minutesBetweenCommits: number;
  readonly latestMinutesAgo: number;
  readonly pullRequests?: ReadonlyArray<DemoPullRequest>;
  readonly checkouts: Partial<Record<DemoMachineKey, DemoCheckout>>;
}

interface DemoLayout {
  readonly pinned: ReadonlyArray<string>;
  readonly groups: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly repositories: ReadonlyArray<string>;
  }>;
}

const hour = 60;
const day = 24 * hour;

function github(path: string): DemoRemote {
  return { _tag: "Remote", host: "github.com", path };
}

export const demoGithubLogin = "pondhopper";

export const demoMachines: ReadonlyArray<DemoMachine> = [
  {
    key: "macbook",
    hostname: "kits-macbook-pro",
    prettyName: "MacBook Pro",
    platform: "darwin",
    purpose: "development",
    features: { repositories: true, sessions: true },
    kind: "laptop",
    os: "macOS 26.1",
    model: { name: "MacBook Pro", detail: "16-inch, 2024" },
    hypervisor: null,
    architecture: "arm64",
    cpu: { model: "Apple M4 Max", cores: 16 },
    memoryGiB: 64,
    memoryUsedGiB: 41,
    disks: [
      {
        name: "Macintosh HD",
        totalGiB: 1858,
        freeGiB: 612,
        purgeableGiB: 96,
        growthGiBPerDay: 5.5,
      },
    ],
    networkLink: { type: "wifi" },
    load: 3.2,
    bootedDaysAgo: 6,
    pairedDaysAgo: 142,
    home: "/Users/kit",
    roots: { repositories: "/Users/kit/Projects", work: "/Users/kit/Work" },
    archive: "/Users/kit/Archive",
    gitVersion: "2.51.1",
    trash: [
      {
        remote: github("pondhopper/websocket-playground"),
        folder: "websocket-playground",
        branch: "main",
        subject: "Try a reconnecting client",
        committedDaysAgo: 210,
        trashedDaysAgo: 3,
        sizeMiB: 186,
      },
    ],
  },
  {
    key: "studio",
    hostname: "studio",
    prettyName: "Mac Studio",
    platform: "darwin",
    purpose: "development",
    features: { repositories: true, sessions: true },
    kind: "mac-studio",
    os: "macOS 26.1",
    model: { name: "Mac Studio", detail: "2025" },
    hypervisor: null,
    architecture: "arm64",
    cpu: { model: "Apple M3 Ultra", cores: 28 },
    memoryGiB: 96,
    memoryUsedGiB: 58,
    disks: [
      {
        name: "Macintosh HD",
        totalGiB: 3720,
        freeGiB: 2210,
        purgeableGiB: 184,
        growthGiBPerDay: -9,
      },
    ],
    networkLink: { type: "ethernet", bitsPerSecond: 10e9 },
    load: 5.8,
    bootedDaysAgo: 23,
    pairedDaysAgo: 131,
    home: "/Users/kit",
    roots: { repositories: "/Users/kit/Projects", work: "/Users/kit/Work" },
    archive: "/Users/kit/Archive",
    gitVersion: "2.51.1",
    trash: [],
  },
  {
    key: "workstation",
    hostname: "workstation",
    prettyName: null,
    platform: "linux",
    purpose: "development",
    features: { repositories: true, sessions: true },
    kind: "desktop",
    os: "Ubuntu 26.04 LTS",
    model: { name: "X870E Taichi", detail: "ASRock" },
    hypervisor: null,
    architecture: "x86_64",
    cpu: { model: "AMD Ryzen 9 9950X", cores: 32 },
    memoryGiB: 128,
    memoryUsedGiB: 37,
    disks: [
      { name: "/", totalGiB: 1863, freeGiB: 940 },
      { name: "/mnt/models", totalGiB: 3726, freeGiB: 1890 },
    ],
    networkLink: { type: "ethernet", bitsPerSecond: 2.5e9 },
    load: 2.4,
    bootedDaysAgo: 11,
    pairedDaysAgo: 128,
    home: "/home/kit",
    roots: { repositories: "/home/kit/src", work: "/home/kit/work" },
    archive: "/home/kit/archive",
    gitVersion: "2.51.0",
    trash: [],
  },
  {
    key: "homelab",
    hostname: "homelab",
    prettyName: null,
    platform: "linux",
    purpose: "server",
    features: { repositories: true, sessions: true },
    kind: "server",
    os: "Debian GNU/Linux 13 (trixie)",
    model: { name: "Standard PC (Q35 + ICH9, 2009)", detail: "QEMU" },
    hypervisor: "kvm",
    architecture: "x86_64",
    cpu: { model: "Intel(R) N305", cores: 8 },
    memoryGiB: 32,
    memoryUsedGiB: 19,
    disks: [
      { name: "rpool", totalGiB: 225, freeGiB: 126 },
      { name: "backups", totalGiB: 1862, freeGiB: 84, growthGiBPerDay: 4.6 },
      { name: "tank", totalGiB: 21_600, freeGiB: 8440 },
    ],
    networkLink: { type: "virtual" },
    load: 0.9,
    bootedDaysAgo: 64,
    pairedDaysAgo: 97,
    home: "/home/kit",
    roots: { repositories: "/home/kit/src", work: "/home/kit/work" },
    archive: null,
    gitVersion: "2.47.3",
    trash: [],
  },
  {
    key: "devbox",
    hostname: "devbox",
    prettyName: null,
    platform: "linux",
    purpose: "development",
    features: { repositories: true, sessions: true },
    kind: "cloud",
    os: "Ubuntu 24.04.3 LTS",
    model: null,
    hypervisor: "kvm",
    architecture: "aarch64",
    cpu: { model: "Neoverse-N1", cores: 16 },
    memoryGiB: 32,
    memoryUsedGiB: 12,
    disks: [{ name: "/", totalGiB: 320, freeGiB: 141 }],
    networkLink: { type: "virtual" },
    load: 1.3,
    bootedDaysAgo: 18,
    pairedDaysAgo: 54,
    home: "/home/kit",
    roots: { repositories: "/home/kit/src", work: "/home/kit/work" },
    archive: "/home/kit/archive",
    gitVersion: "2.43.0",
    trash: [],
  },
  {
    key: "nas",
    hostname: "nas",
    prettyName: null,
    platform: "linux",
    purpose: "storage",
    features: { repositories: false, sessions: false },
    kind: "server",
    os: "Debian GNU/Linux 13 (trixie)",
    model: { name: "X11SCL-F", detail: "Supermicro" },
    hypervisor: null,
    architecture: "x86_64",
    cpu: { model: "Intel(R) Xeon(R) E-2236", cores: 12 },
    memoryGiB: 64,
    memoryUsedGiB: 47,
    disks: [
      { name: "/", totalGiB: 464, freeGiB: 402 },
      { name: "tank", totalGiB: 44_700, freeGiB: 17_320, growthGiBPerDay: 38 },
    ],
    networkLink: { type: "ethernet", bitsPerSecond: 1e9 },
    load: 0.7,
    bootedDaysAgo: 88,
    pairedDaysAgo: 41,
    home: "/home/kit",
    roots: { repositories: "/home/kit/src", work: "/home/kit/work" },
    archive: null,
    gitVersion: "2.47.3",
    trash: [],
  },
  {
    key: "dns-primary",
    hostname: "dns-primary",
    prettyName: null,
    platform: "linux",
    purpose: "network",
    features: { repositories: false, sessions: false },
    kind: "server",
    os: "Debian GNU/Linux 13 (trixie)",
    model: { name: "Standard PC (Q35 + ICH9, 2009)", detail: "QEMU" },
    hypervisor: "kvm",
    architecture: "x86_64",
    cpu: { model: "Intel(R) N305", cores: 2 },
    memoryGiB: 4,
    memoryUsedGiB: 1.6,
    disks: [{ name: "/", totalGiB: 32, freeGiB: 21 }],
    networkLink: { type: "virtual" },
    load: 0.2,
    bootedDaysAgo: 64,
    pairedDaysAgo: 38,
    home: "/home/kit",
    roots: { repositories: "/home/kit/src", work: "/home/kit/work" },
    archive: null,
    gitVersion: "2.47.3",
    trash: [],
  },
  {
    key: "dns-backup",
    hostname: "dns-backup",
    prettyName: null,
    platform: "linux",
    purpose: "network",
    features: { repositories: false, sessions: false },
    kind: "server",
    os: "Debian GNU/Linux 13 (trixie)",
    model: { name: "Standard PC (Q35 + ICH9, 2009)", detail: "QEMU" },
    hypervisor: "kvm",
    architecture: "aarch64",
    cpu: { model: "Neoverse-N1", cores: 2 },
    memoryGiB: 4,
    memoryUsedGiB: 1.4,
    disks: [{ name: "/", totalGiB: 32, freeGiB: 23 }],
    networkLink: { type: "virtual" },
    load: 0.1,
    bootedDaysAgo: 18,
    pairedDaysAgo: 36,
    home: "/home/kit",
    roots: { repositories: "/home/kit/src", work: "/home/kit/work" },
    archive: null,
    gitVersion: "2.47.3",
    trash: [],
  },
];

export const demoRepositories: ReadonlyArray<DemoRepository> = [
  {
    key: "fleetfrog",
    remote: github("jameswyse/fleetfrog"),
    folder: "fleetfrog",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "feat(web): group repositories into sections",
      "feat(hub): show agent updates in Fleet",
      "chore(deps): upgrade dependencies, Node.js and pnpm",
      "fix(web): keep the grid's header in view while scrolling",
      "feat(agent): stash changes before switching branches",
    ],
    minutesBetweenCommits: 7 * hour,
    latestMinutesAgo: 95,
    pullRequests: [
      { number: 47, title: "Run the hub with a demo fleet", branch: "feat/demo-fleet" },
      { number: 44, title: "Keep the grid's header in view", branch: "fix/sticky-header" },
      {
        number: 43,
        title: "Hide the update banner once agents update",
        branch: "fix/update-banner",
        merged: true,
      },
      {
        number: 42,
        title: "Show what the Trash takes up",
        branch: "feat/trash-sizes",
        merged: true,
      },
      {
        number: 41,
        title: "Clearer pairing instructions",
        branch: "fix/pairing-copy",
        merged: true,
      },
    ],
    checkouts: {
      macbook: {
        branch: {
          name: "feat/demo-fleet",
          commits: [
            "feat(hub): simulate agents for the demo fleet",
            "feat(hub): seed the demo with repositories and machines",
          ],
          unpushed: 1,
          minutesAgo: 18,
        },
        branches: [
          {
            name: "fix/pairing-copy",
            commits: ["fix(web): clearer pairing instructions"],
            minutesAgo: 6 * day,
            merged: true,
          },
        ],
        changes: [
          ".M apps/hub/src/demo/runSimulatedAgent.ts",
          ".M apps/hub/src/main.ts",
          "?? apps/hub/src/demo/demoFleetData.ts",
        ],
        worktrees: [
          {
            folder: "fleetfrog-sticky-header",
            branch: {
              name: "fix/sticky-header",
              commits: ["fix(web): keep the grid's header in view while scrolling"],
              minutesAgo: 3 * hour,
            },
          },
          {
            folder: "update-banner",
            branch: {
              name: "fix/update-banner",
              commits: ["fix(web): hide the update banner once agents update"],
              minutesAgo: 2 * day,
              upstream: "Gone",
            },
          },
          {
            folder: "fleetfrog-trash-sizes",
            branch: {
              name: "feat/trash-sizes",
              commits: ["feat(web): show what the Trash takes up"],
              minutesAgo: 4 * day,
              upstream: "Gone",
            },
          },
          {
            folder: "virtual-grid",
            branch: {
              name: "spike/virtual-grid",
              commits: ["spike(web): virtualise the grid's rows"],
              minutesAgo: 6 * day,
              upstream: "Gone",
            },
          },
        ],
        deletedBranches: [{ name: "spike/sqlite-wal", daysAgo: 2 }],
        fetchedMinutesAgo: 12,
      },
      studio: { fetchedMinutesAgo: 40 },
      workstation: { behind: 3, fetchedMinutesAgo: 70 },
      homelab: { fetchedMinutesAgo: 25 },
      devbox: { fetchedMinutesAgo: 30 },
    },
  },
  {
    key: "lilypad-api",
    remote: github("lilypad-hq/api"),
    folder: "api",
    root: "work",
    defaultBranch: "main",
    history: [
      "Retry webhook deliveries with backoff",
      "Add an index for invoices by customer",
      "Return 409 when an idempotency key is reused",
      "Upgrade Postgres driver",
      "Log slow queries over 200 ms",
    ],
    minutesBetweenCommits: 5 * hour,
    latestMinutesAgo: 50,
    pullRequests: [
      { number: 1284, title: "Cap webhook retries at 24 hours", branch: "fix/webhook-retries" },
      { number: 1279, title: "Rate limit by API key", branch: "feat/rate-limits", draft: true },
    ],
    checkouts: {
      macbook: {
        branch: {
          name: "fix/webhook-retries",
          commits: ["Cap webhook retries at 24 hours", "Test retry schedule edges"],
          minutesAgo: 35,
        },
        changes: [".M src/webhooks/deliver.ts", ".M src/webhooks/deliver.test.ts"],
        fetchedMinutesAgo: 20,
      },
      studio: { unfetched: 2, fetchedMinutesAgo: 9 * hour },
      devbox: {
        branch: {
          name: "feat/rate-limits",
          commits: ["Rate limit by API key", "Share limits across instances with Redis"],
          minutesAgo: 5 * hour,
        },
        fetchedMinutesAgo: 30,
      },
    },
  },
  {
    key: "lilypad-web",
    remote: github("lilypad-hq/web"),
    folder: "web",
    root: "work",
    defaultBranch: "main",
    history: [
      "Show plan limits on the billing page",
      "Fix focus order in the invite dialog",
      "Move dashboard charts to the new tokens",
      "Lazy load the onboarding checklist",
    ],
    minutesBetweenCommits: 4 * hour,
    latestMinutesAgo: 3 * hour,
    pullRequests: [
      { number: 812, title: "Redesign checkout", branch: "feat/checkout-v2", draft: true },
    ],
    checkouts: {
      macbook: {
        stashes: [
          "WIP on main: try a sticky summary bar",
          "On main: invite dialog spacing experiments",
        ],
        droppedStashes: [{ message: "On main: old chart colours", daysAgo: 4 }],
        fetchedMinutesAgo: 20,
      },
      studio: {
        branch: {
          name: "feat/checkout-v2",
          commits: [
            "Split checkout into steps",
            "Add order summary card",
            "Validate addresses inline",
            "Remember the last payment method",
          ],
          unpushed: 4,
          minutesAgo: 12,
        },
        changes: [
          ".M src/checkout/CheckoutPage.tsx",
          ".M src/checkout/steps.ts",
          "A. src/checkout/OrderSummary.tsx",
          "?? src/checkout/OrderSummary.test.tsx",
          "?? src/checkout/addresses.ts",
        ],
        fetchedMinutesAgo: 45,
      },
      devbox: { fetchedMinutesAgo: 30 },
    },
  },
  {
    key: "lilypad-mobile",
    remote: github("lilypad-hq/mobile"),
    folder: "mobile",
    root: "work",
    defaultBranch: "main",
    history: [
      "Bump build number for 3.2.1",
      "Handle expired sessions on resume",
      "Cache avatars on disk",
      "Fix dark mode in receipts",
      "Ask for notification permission later",
      "Add haptics to the pay button",
      "Update Expo SDK",
    ],
    minutesBetweenCommits: 6 * hour,
    latestMinutesAgo: 2 * hour,
    checkouts: {
      macbook: {
        branch: {
          name: "release/3.2",
          commits: ["Bump build number for 3.2.1"],
          minutesAgo: 2 * day,
        },
        branches: [
          {
            name: "feat/offline-receipts",
            commits: ["Queue receipts offline"],
            minutesAgo: 9 * day,
          },
          {
            name: "fix/android-back",
            commits: ["Respect the Android back gesture"],
            minutesAgo: 13 * day,
          },
        ],
        fetchedMinutesAgo: 20,
      },
      studio: { behind: 6, fetchedMinutesAgo: 40 },
    },
  },
  {
    key: "design-system",
    remote: github("lilypad-hq/design-system"),
    folder: "design-system",
    root: "work",
    defaultBranch: "main",
    history: [
      "Publish 4.12.0",
      "Add a compact size to Select",
      "Darken the focus ring in dark mode",
      "Document spacing tokens",
    ],
    minutesBetweenCommits: day,
    latestMinutesAgo: 20 * hour,
    pullRequests: [{ number: 233, title: "Colour tokens v2", branch: "feat/tokens-v2" }],
    checkouts: {
      macbook: {
        branch: {
          name: "feat/tokens-v2",
          commits: ["Rename colour tokens by role", "Generate tokens for both themes"],
          unpushed: 1,
          minutesAgo: 80,
        },
        fetchedMinutesAgo: 20,
      },
      studio: { fetchedMinutesAgo: 40 },
      workstation: { fetchedMinutesAgo: 70 },
    },
  },
  {
    key: "ops-runbooks",
    remote: github("lilypad-hq/ops-runbooks"),
    folder: "ops-runbooks",
    root: "work",
    defaultBranch: "main",
    history: [
      "Add a runbook for queue backlogs",
      "Update on-call escalation contacts",
      "Document the database failover drill",
    ],
    minutesBetweenCommits: 3 * day,
    latestMinutesAgo: 2 * day,
    checkouts: {
      macbook: { fetchedMinutesAgo: 20 },
      devbox: { changes: [".M runbooks/queue-backlog.md"], fetchedMinutesAgo: 30 },
    },
  },
  {
    key: "terraform-modules",
    remote: github("lilypad-hq/terraform-modules"),
    folder: "terraform-modules",
    root: "work",
    defaultBranch: "main",
    history: [
      "Pin the AWS provider to 6.x",
      "Add lifecycle rules to log buckets",
      "Tag every resource with its cost centre",
    ],
    minutesBetweenCommits: 2 * day,
    latestMinutesAgo: 30 * hour,
    checkouts: {
      workstation: { fetchedMinutesAgo: 70 },
      devbox: {
        branch: {
          name: "feat/eks-1-34",
          commits: ["Upgrade EKS to 1.34", "Move node groups to Graviton"],
          unpushed: 2,
          minutesAgo: 3 * hour,
        },
        changes: [".M modules/eks/variables.tf"],
        fetchedMinutesAgo: 30,
      },
    },
  },
  {
    key: "astro",
    remote: github("withastro/astro"),
    folder: "astro",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "fix: preserve trailing slashes in redirects",
      "feat(content): faster collection loading",
      "chore: update dependencies",
      "fix(dev): restart the server when the config changes",
    ],
    minutesBetweenCommits: 2 * hour,
    latestMinutesAgo: 40,
    checkouts: {
      macbook: { fetchedMinutesAgo: 20 },
      studio: { unfetched: 5, fetchedMinutesAgo: 2 * day },
    },
  },
  {
    key: "bun",
    remote: github("oven-sh/bun"),
    folder: "bun",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "Faster `bun install` lockfile parsing",
      "fix(node:http): handle aborted requests",
      "Update WebKit",
      "bun test: support --bail with a count",
      "fix(bundler): keep comments in CSS output",
    ],
    minutesBetweenCommits: 45,
    latestMinutesAgo: 25,
    checkouts: {
      workstation: { behind: 27, fetchedMinutesAgo: 70 },
    },
  },
  {
    key: "effect",
    remote: github("Effect-TS/effect"),
    folder: "effect",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "fix(Stream): interrupt the upstream on timeout",
      "feat(Schema): add Schema.TemplateLiteralParser",
      "docs: clarify Layer.provideMerge",
      "fix(rpc): flush acknowledgements before closing",
    ],
    minutesBetweenCommits: 3 * hour,
    latestMinutesAgo: 2 * hour,
    pullRequests: [
      {
        number: 5921,
        title: "Interrupt the upstream when a stream times out",
        branch: "fix/stream-timeout",
      },
    ],
    checkouts: {
      macbook: { fetchedMinutesAgo: 20 },
      studio: {
        branch: {
          name: "fix/stream-timeout",
          commits: [
            "fix(Stream): interrupt the upstream on timeout",
            "test(Stream): cover timeouts with finalizers",
            "docs(Stream): note interruption on timeout",
          ],
          unpushed: 3,
          minutesAgo: 50,
        },
        fetchedMinutesAgo: 40,
      },
      workstation: { fetchedMinutesAgo: 70 },
    },
  },
  {
    key: "excalidraw",
    remote: github("excalidraw/excalidraw"),
    folder: "excalidraw",
    root: "repositories",
    defaultBranch: "master",
    history: [
      "feat: snap arrows to element midpoints",
      "fix: text wrapping in containers",
      "perf: cache rough.js shapes per zoom level",
      "chore: bump dependencies",
    ],
    minutesBetweenCommits: 9 * hour,
    latestMinutesAgo: 5 * hour,
    checkouts: {
      macbook: { fetchedMinutesAgo: 20 },
      studio: {
        branch: {
          name: "feat/arrow-snap",
          commits: ["feat: snap arrows to element midpoints"],
          unpushed: 1,
          minutesAgo: 4 * hour,
        },
        operation: "rebase",
        changes: [
          "UU packages/excalidraw/element/binding.ts",
          "M. packages/excalidraw/element/arrows.ts",
        ],
        fetchedMinutesAgo: 4 * hour,
      },
    },
  },
  {
    key: "oxc",
    remote: github("oxc-project/oxc"),
    folder: "oxc",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "perf(lexer): skip whitespace with SIMD",
      "feat(linter): add no-useless-spread",
      "fix(parser): report duplicate exports",
      "refactor(semantic): store scopes in an arena",
    ],
    minutesBetweenCommits: 80,
    latestMinutesAgo: 30,
    checkouts: {
      macbook: { fetchedMinutesAgo: 20 },
      workstation: {
        branch: {
          name: "perf/lexer-simd",
          commits: [
            "perf(lexer): skip whitespace with SIMD",
            "perf(lexer): scan identifiers 16 bytes at a time",
            "bench: add a large TypeScript fixture",
            "perf(lexer): avoid bounds checks in the hot loop",
            "test(lexer): fuzz the SIMD paths",
          ],
          unpushed: 5,
          upstream: "None",
          minutesAgo: 9,
        },
        changes: [
          ".M crates/oxc_parser/src/lexer/mod.rs",
          ".M crates/oxc_parser/src/lexer/simd.rs",
          ".M tasks/benchmark/benches/lexer.rs",
          "?? crates/oxc_parser/src/lexer/simd_neon.rs",
        ],
        fetchedMinutesAgo: 70,
      },
    },
  },
  {
    key: "tailwindcss",
    remote: github("tailwindlabs/tailwindcss"),
    folder: "tailwindcss",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "Support `@variant` inside `@utility`",
      "Fix sorting of arbitrary properties",
      "Improve candidate extraction in Svelte files",
    ],
    minutesBetweenCommits: 6 * hour,
    latestMinutesAgo: 4 * hour,
    checkouts: {
      macbook: { unfetched: 3, fetchedMinutesAgo: day },
      studio: { fetchedMinutesAgo: 40 },
    },
  },
  {
    key: "tanstack-router",
    remote: github("TanStack/router"),
    folder: "router",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "fix: preserve search params on redirect",
      "feat: typed route masks",
      "docs: loader deps",
    ],
    minutesBetweenCommits: 7 * hour,
    latestMinutesAgo: 6 * hour,
    checkouts: {
      macbook: { fetchedMinutesAgo: 20 },
      workstation: { fetchedMinutesAgo: 70 },
    },
  },
  {
    key: "vite",
    remote: github("vitejs/vite"),
    folder: "vite",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "fix(css): keep import order for lazy chunks",
      "feat(env): support `envPrefix` arrays",
      "perf(hmr): batch updates within a frame",
      "fix(ssr): handle circular imports in the module graph",
      "chore(deps): update rolldown",
      "docs: explain the environment API",
      "fix(optimizer): rerun when the lockfile changes",
      "test: stabilise the HMR playground",
      "refactor: share the resolver between environments",
    ],
    minutesBetweenCommits: 3 * hour,
    latestMinutesAgo: 70,
    pullRequests: [
      {
        number: 21134,
        title: "fix(css): keep import order for lazy chunks",
        branch: "fix/css-import-order",
      },
    ],
    checkouts: {
      macbook: { behind: 8, fetchedMinutesAgo: 20 },
      workstation: {
        branch: {
          name: "fix/css-import-order",
          commits: ["fix(css): keep import order for lazy chunks"],
          minutesAgo: 6 * hour,
        },
        changes: [".M packages/vite/src/node/plugins/css.ts"],
        fetchedMinutesAgo: 70,
      },
    },
  },
  {
    key: "home-assistant",
    remote: github("home-assistant/core"),
    folder: "home-assistant-core",
    root: "repositories",
    defaultBranch: "dev",
    history: [
      "Add energy sensors to the Shelly integration",
      "Bump aiohttp to 3.13",
      "Fix unit conversion for wind speed",
    ],
    minutesBetweenCommits: 30,
    latestMinutesAgo: 15,
    checkouts: {
      homelab: { fetchedMinutesAgo: 25 },
      workstation: { behind: 14, fetchedMinutesAgo: 70 },
    },
  },
  {
    key: "immich",
    remote: github("immich-app/immich"),
    folder: "immich",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "feat: faster thumbnail generation",
      "fix(web): album sharing for partners",
      "chore: update machine learning models",
    ],
    minutesBetweenCommits: 4 * hour,
    latestMinutesAgo: 3 * hour,
    checkouts: {
      homelab: { fetchedMinutesAgo: 25 },
    },
  },
  {
    key: "homelab",
    remote: { _tag: "Remote", host: "gitea.pond.example", path: "kit/homelab" },
    folder: "homelab",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "Move Immich to its own VM",
      "Back up Postgres nightly",
      "Add a Grafana dashboard for the UPS",
      "Renew certificates with DNS challenges",
    ],
    minutesBetweenCommits: 2 * day,
    latestMinutesAgo: day,
    checkouts: {
      macbook: { fetchedMinutesAgo: 20 },
      workstation: { fetchedMinutesAgo: 70 },
      homelab: {
        changes: [".M stacks/immich/compose.yaml", ".M stacks/monitoring/grafana.ini"],
        fetchedMinutesAgo: 25,
      },
    },
  },
  {
    key: "dotfiles",
    remote: github("pondhopper/dotfiles"),
    folder: "dotfiles",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "Use zoxide for cd",
      "Add a Ghostty theme",
      "Sign commits with SSH keys",
      "Alias gs to git status --short",
    ],
    minutesBetweenCommits: 4 * day,
    latestMinutesAgo: 2 * day,
    checkouts: {
      macbook: { fetchedMinutesAgo: 20 },
      studio: { changes: [".M ghostty/config"], fetchedMinutesAgo: 40 },
      workstation: { fetchedMinutesAgo: 70 },
      homelab: { fetchedMinutesAgo: 25 },
      devbox: { behind: 2, fetchedMinutesAgo: 30 },
    },
  },
  {
    key: "recipe-box",
    remote: github("pondhopper/recipe-box"),
    folder: "recipe-box",
    root: "repositories",
    defaultBranch: "main",
    history: ["Scale ingredients by servings", "Import recipes from a URL", "Add a shopping list"],
    minutesBetweenCommits: 3 * day,
    latestMinutesAgo: 5 * day,
    checkouts: {
      macbook: {
        branch: {
          name: "feat/meal-planner",
          commits: ["Plan meals for the week", "Drag recipes onto days"],
          unpushed: 1,
          minutesAgo: 26 * hour,
        },
        changes: [".M src/planner/Week.tsx", "?? src/planner/drag.ts", "?? src/planner/Day.tsx"],
        fetchedMinutesAgo: 20,
      },
      studio: { fetchedMinutesAgo: 40 },
    },
  },
  {
    key: "blog",
    remote: github("pondhopper/pondhopper.dev"),
    folder: "pondhopper.dev",
    root: "repositories",
    defaultBranch: "main",
    history: [
      "Post: one dashboard for every machine",
      "Add an RSS feed",
      "Post: moving my homelab to Proxmox",
    ],
    minutesBetweenCommits: 9 * day,
    latestMinutesAgo: 3 * day,
    pullRequests: [
      {
        number: 12,
        title: "Post: one dashboard for every machine",
        branch: "post/fleet-dashboard",
        merged: true,
      },
    ],
    checkouts: {
      macbook: {
        branch: {
          name: "post/fleet-dashboard",
          commits: ["Post: one dashboard for every machine"],
          upstream: "Gone",
          merged: true,
          minutesAgo: 3 * day,
        },
        fetchedMinutesAgo: 20,
      },
      studio: { fetchedMinutesAgo: 40 },
    },
  },
  {
    key: "nvim-config",
    remote: { _tag: "Remote", host: "codeberg.org", path: "pondhopper/nvim-config" },
    folder: "nvim-config",
    root: "repositories",
    defaultBranch: "main",
    history: ["Switch to blink.cmp", "Map <leader>gs to lazygit", "Format on save with conform"],
    minutesBetweenCommits: 6 * day,
    latestMinutesAgo: 4 * day,
    checkouts: {
      macbook: { fetchedMinutesAgo: 20 },
      workstation: { fetchedMinutesAgo: 70 },
      devbox: { fetchedMinutesAgo: 30 },
    },
  },
  {
    key: "advent-of-code",
    remote: github("pondhopper/advent-of-code"),
    folder: "advent-of-code",
    root: "repositories",
    defaultBranch: "main",
    history: ["Day 12 part 2", "Day 12 part 1", "Day 11", "Day 10 with a flood fill"],
    minutesBetweenCommits: day,
    latestMinutesAgo: 300 * day,
    checkouts: {
      workstation: {
        unpushed: ["Day 13 part 1", "Faster grid parsing", "Day 12 cleanup"],
        changes: [
          ".M 2025/day13/main.go",
          "?? 2025/day13/input.txt",
          "?? 2025/day14/main.go",
          "?? 2025/day14/input.txt",
        ],
        fetchedMinutesAgo: 70,
      },
    },
  },
  {
    key: "scratch",
    remote: { _tag: "Local", rootCommit: "4f1c2a9be03d7e6158a2c4d90f7b3e61a8c5d214" },
    folder: "scratch",
    root: "repositories",
    defaultBranch: "main",
    history: ["Try the new Temporal API", "Benchmark JSON parsers", "Sketch a CRDT counter"],
    minutesBetweenCommits: 9 * day,
    latestMinutesAgo: 6 * day,
    checkouts: {
      macbook: {
        changes: [
          ".M temporal/zones.ts",
          "?? temporal/calendars.ts",
          "?? notes.md",
          "?? sqlite/wal.ts",
          "?? sqlite/bench.ts",
          "?? crdt/register.ts",
        ],
      },
    },
  },
  {
    key: "portfolio",
    remote: github("pondhopper/portfolio-2022"),
    folder: "portfolio-2022",
    root: "repositories",
    defaultBranch: "main",
    history: ["Add case studies", "Dark mode", "First version"],
    minutesBetweenCommits: 20 * day,
    latestMinutesAgo: 700 * day,
    checkouts: {
      macbook: { archivedDaysAgo: 40, fetchedMinutesAgo: 41 * day },
    },
  },
  {
    key: "lilypad-admin",
    remote: github("lilypad-hq/legacy-admin"),
    folder: "legacy-admin",
    root: "work",
    defaultBranch: "master",
    history: ["Remove the reports page", "Upgrade to Rails 7.1", "Add audit log"],
    minutesBetweenCommits: 30 * day,
    latestMinutesAgo: 200 * day,
    checkouts: {
      studio: { archivedDaysAgo: 75, fetchedMinutesAgo: 80 * day },
    },
  },
];

export const demoMachineGroups: ReadonlyArray<{
  readonly group: MachineGroup;
  readonly machines: ReadonlyArray<DemoMachineKey>;
}> = [
  {
    group: {
      id: MachineGroupId.make("3f1c2b7a-8d4e-4f6a-9b0c-5e7d8c9a0b1f"),
      name: "Workstations",
      color: "blue",
      icon: "monitor",
    },
    machines: ["macbook", "studio", "workstation"],
  },
  {
    group: {
      id: MachineGroupId.make("7a9e4d2c-1b3f-4c5d-8e6a-0f1b2c3d4e5a"),
      name: "Homelab",
      color: "teal",
      icon: "server",
    },
    machines: ["homelab", "nas"],
  },
  {
    group: {
      id: MachineGroupId.make("e8b1f0a4-6c2d-4a7e-8b3f-9d0c1e2f3a4b"),
      name: "Network",
      color: "amber",
      icon: "network",
    },
    machines: ["dns-primary", "dns-backup"],
  },
  {
    group: {
      id: MachineGroupId.make("c5d6e7f8-2a3b-4c1d-9e0f-6a7b8c9d0e1f"),
      name: "Cloud",
      color: "violet",
      icon: "cloud",
    },
    machines: ["devbox"],
  },
];

export const demoLayout: DemoLayout = {
  pinned: ["fleetfrog", "lilypad-api"],
  groups: [
    {
      id: "6f9a3c1e-2b7d-4e8a-9c5f-1d2e3f4a5b6c",
      name: "Lilypad",
      repositories: [
        "lilypad-web",
        "lilypad-mobile",
        "design-system",
        "ops-runbooks",
        "terraform-modules",
      ],
    },
    {
      id: "0c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
      name: "Open source",
      repositories: [
        "astro",
        "bun",
        "effect",
        "excalidraw",
        "oxc",
        "tailwindcss",
        "tanstack-router",
        "vite",
      ],
    },
    {
      id: "3d2c1b0a-9f8e-4d7c-b6a5-4e3d2c1b0a9f",
      name: "Homelab",
      repositories: ["homelab", "home-assistant", "immich"],
    },
  ],
};
