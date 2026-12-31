import { nameFromTitle } from "@fleetfrog/protocol/library/libraryNames";

import { uuidFrom } from "./demoWorld.ts";

import type { NonEmptyReadonlyArray } from "effect/Array";

import type { DemoMachineKey } from "./demoFleetData.ts";

export interface DemoLibraryFile {
  readonly path: string;
  readonly source: string;
}

export interface DemoLibraryVersion {
  readonly hoursAgo: number;
  readonly files: NonEmptyReadonlyArray<DemoLibraryFile>;
}

export interface DemoLibraryItem {
  readonly title: string;
  readonly project: string | null;
  readonly folder?: string;
  readonly pinned?: boolean;
  readonly savedOn?: DemoMachineKey;
  readonly trashedHoursAgo?: number;
  readonly archived?: {
    readonly hoursAgo: number;
    readonly reason: string;
    readonly replacement: DemoLibraryItem;
  };
  readonly versions: NonEmptyReadonlyArray<DemoLibraryVersion>;
}

const day = 24;

const file = (path: string, source = path): DemoLibraryFile => ({ path, source });

const webhooks: DemoLibraryItem = {
  title: "How webhook deliveries retry",
  project: "Lilypad",
  folder: "Guides",
  pinned: true,
  versions: [
    { hoursAgo: 4 * day, files: [file("webhook-deliveries.md", "webhook-deliveries-1.md")] },
    { hoursAgo: 1.5, files: [file("webhook-deliveries.md", "webhook-deliveries-2.md")] },
  ],
};

const checkoutSteps: DemoLibraryItem = {
  title: "Checkout, step by step",
  project: "Lilypad",
  folder: "Guides",
  versions: [
    {
      hoursAgo: 2.3,
      files: [
        file("1-address.png", "checkout/1-address.png"),
        file("2-delivery.png", "checkout/2-delivery.png"),
        file("3-payment.png", "checkout/3-payment.png"),
      ],
    },
  ],
};

const nodeUpgrade: DemoLibraryItem = {
  title: "Moving to EKS 1.34 and Graviton",
  project: "Lilypad platform",
  versions: [{ hoursAgo: 6.1, files: [file("node-upgrade.pdf")] }],
};

export const demoLibraryItems: ReadonlyArray<DemoLibraryItem> = [
  webhooks,
  checkoutSteps,
  nodeUpgrade,
  {
    title: "Checkout release",
    savedOn: "workstation",
    project: "Lilypad",
    folder: "Plans",
    versions: [{ hoursAgo: 3, files: [file("checkout-release.md")] }],
  },
  {
    title: "Buying a lily, start to finish",
    project: "Lilypad",
    versions: [{ hoursAgo: 5, files: [file("checkout.webm")] }],
  },
  {
    title: "Colour tokens by role",
    project: "Lilypad",
    folder: "Mock-ups",
    versions: [{ hoursAgo: 20, files: [file("colour-tokens.svg")] }],
  },
  {
    title: "Spring pond landing page",
    project: "Lilypad",
    folder: "Mock-ups",
    versions: [
      {
        hoursAgo: 1.8 * day,
        files: [
          file("index.html", "website/index.html"),
          file("pond.js", "website/pond.js"),
          file("styles/pond.css", "website/styles/pond.css"),
          file("images/lily.svg", "website/images/lily.svg"),
        ],
      },
    ],
  },
  {
    title: "Pond sensor case",
    savedOn: "studio",
    project: "Homelab",
    versions: [
      {
        hoursAgo: 9 * day,
        files: [file("lid.stl", "lid-1/lid.stl"), file("base.stl", "lid-2/base.stl")],
      },
      {
        hoursAgo: 2.7 * day,
        files: [
          file("lid.stl", "lid-2/lid.stl"),
          file("base.stl", "lid-2/base.stl"),
          file("print-notes.md", "lid-2/print-notes.md"),
        ],
      },
    ],
  },
  {
    title: "Staging deliveries",
    project: "Lilypad",
    versions: [{ hoursAgo: 5 * day, files: [file("staging-deliveries.ndjson.gz")] }],
  },
  {
    title: "Watering log",
    project: null,
    versions: [{ hoursAgo: 6 * day, files: [file("watering-log.csv")] }],
  },
  {
    title: "Webhook retry plan",
    project: "Lilypad",
    archived: { hoursAgo: 1.4, reason: "Retries now stop after 24 hours.", replacement: webhooks },
    versions: [
      {
        hoursAgo: 8 * day,
        files: [file("webhook-retry-plan.md", "webhook-deliveries-1.md")],
      },
    ],
  },
  {
    title: "Checkout on one page",
    project: "Lilypad",
    trashedHoursAgo: 4 * day,
    versions: [{ hoursAgo: 12 * day, files: [file("checkout-sketch.svg")] }],
  },
];

export const libraryItemName = ({ title, versions }: DemoLibraryItem) => {
  const { files } = versions[0];

  return nameFromTitle(title, files.length === 1 ? files[0].path : null);
};

export const libraryItemId = ({ title }: DemoLibraryItem) => uuidFrom("library item", title);

export const librarySaveId = ({ title }: DemoLibraryItem, version: number) =>
  uuidFrom("library save", title, String(version));

function latestSave(item: DemoLibraryItem) {
  const { title, project, versions } = item;
  const version = versions.length;
  const { files } = versions.at(-1) ?? versions[0];
  const id = libraryItemId(item);
  const save = librarySaveId(item, version);
  const receipt = { item: id, save, status: "SavingToLibrary" };
  const link = `https://hub.example.com/library/${id}/versions/${version}`;

  const target =
    version > 1
      ? `--item ${id} --expected-version ${version - 1}`
      : `--title "${title}"${project ? ` --project ${uuidFrom("project", project)}` : ""}`;

  return {
    command: `fleetfrog library save ${files.map(({ path }) => path).join(" ")} ${target}`,
    output: [
      JSON.stringify({ save }),
      JSON.stringify(receipt),
      JSON.stringify({ receipt, version, link }, null, 2),
    ].join("\n"),
  };
}

export const webhooksSaved = latestSave(webhooks);
export const checkoutStepsSaved = latestSave(checkoutSteps);
export const nodeUpgradeSaved = latestSave(nodeUpgrade);
