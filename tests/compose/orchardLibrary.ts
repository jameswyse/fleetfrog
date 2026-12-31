import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { Array as Arr, Effect } from "effect";

import { withDashboard } from "../../tools/e2e/dashboard.ts";
import { asOwner } from "./asOwner.ts";

import type { LibrarySave } from "../../packages/protocol/src/library/libraryItem.ts";
import type { Installation } from "./installation.ts";

type Files = Readonly<Record<string, string>>;

interface PlantedItem {
  readonly item: string;
  readonly title: string;
  readonly project: string | null;
  readonly folder: string | null;
  readonly pinned: boolean;
  readonly archived: { readonly reason: string; readonly replacement: string } | null;
  readonly pageStorage: readonly (readonly [string, string])[];
  readonly versions: readonly Files[];
  readonly trashedVersions: readonly number[];
  readonly trashed: boolean;
  readonly leftOutOfLaterSaves?: readonly string[];
}

export type PlantedLibrary = readonly PlantedItem[];

const addressOf = (path: string) => path.split("/").map(encodeURIComponent).join("/");

async function saveFiles(
  hub: Installation,
  cookie: string,
  to: LibrarySave["to"],
  contents: Files,
) {
  const files = Object.entries(contents).map(([path, text]) => ({
    path,
    size: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex"),
  }));

  assert(Arr.isArrayNonEmpty(files));

  const progress = await asOwner(hub, cookie, (client) =>
    client("StartLibrarySave", { save: randomUUID(), to, files }),
  );

  assert(progress._tag === "Uploading");

  const waiting = Object.entries(contents).filter(([path]) => progress.waiting.includes(path));

  for (const [path, body] of waiting) {
    const saved = await fetch(`${hub.url}${progress.address}/${addressOf(path)}`, {
      method: "PUT",
      body,
    });

    assert.equal(saved.status, 200, "The Library refused a file");
  }

  return progress.item;
}

const setPageValue = (
  hub: Installation,
  cookie: string,
  item: string,
  [key, value]: readonly [string, string],
  expectedRevision: number,
) =>
  asOwner(hub, cookie, (client) =>
    client("SavePageStorage", {
      item,
      change: { _tag: "Set", key, value },
      expectedRevision,
    }),
  );

type Planting = Omit<PlantedItem, "item" | "leftOutOfLaterSaves">;

const unremarkable = {
  folder: null,
  pinned: false,
  archived: null,
  pageStorage: [],
  trashedVersions: [],
  trashed: false,
} satisfies Partial<Planting>;

async function plantItem(
  hub: Installation,
  cookie: string,
  planting: Planting,
): Promise<PlantedItem> {
  const { title, project, folder, pinned, archived, pageStorage, versions } = planting;
  const [first = {}, ...later] = versions;

  const item = await saveFiles(
    hub,
    cookie,
    { _tag: "New", title, project, ...(folder !== null && { folder }) },
    first,
  );

  for (const [index, files] of later.entries()) {
    await saveFiles(hub, cookie, { _tag: "Version", item, expectedVersion: index + 1 }, files);
  }

  if (pinned) {
    await asOwner(hub, cookie, (client) => client("EditLibraryItem", { item, pinned }));
  }

  for (const [index, entry] of pageStorage.entries()) {
    await setPageValue(hub, cookie, item, entry, index);
  }

  for (const version of planting.trashedVersions) {
    await asOwner(hub, cookie, (client) => client("TrashFromLibrary", { item, version }));
  }

  if (archived) {
    await asOwner(hub, cookie, (client) => client("ArchiveLibraryItem", { item, ...archived }));
  }

  if (planting.trashed) {
    await asOwner(hub, cookie, (client) => client("TrashFromLibrary", { item, version: null }));
  }

  const latest = versions.at(-1) ?? {};
  const paths = new Set(versions.flatMap(Object.keys));

  return {
    item,
    ...planting,
    leftOutOfLaterSaves: [...paths].filter((path) => !(path in latest)),
  };
}

const orchardMap = "Row 3: apples\n";

const mapIn = (project: string): Planting => ({
  ...unremarkable,
  title: "Orchard map",
  project,
  versions: [{ "map.txt": orchardMap }],
});

const oldMap: Planting = {
  ...unremarkable,
  title: "Old map",
  project: null,
  versions: [{ "map.txt": orchardMap }],
  trashed: true,
};

export async function findMaps(
  hub: Installation,
  cookie: string,
  project: string,
): Promise<PlantedLibrary> {
  const [saved, trashed] = await asOwner(hub, cookie, (client) =>
    Effect.all([
      client("LibraryItems", { sort: { by: "saved", descending: true } }),
      client("LibraryTrash", {}),
    ]),
  );

  const [map] = saved.items;
  const [old] = trashed;
  assert(map && old, "The Library lost a map");

  return [
    { item: map.item, ...mapIn(project) },
    { item: old.item, ...oldMap },
  ];
}

const page = (season: string) =>
  `<!doctype html><title>Field guide</title><img src="photos/tree.svg"><p>${season}</p>\n`;

const drawing = (contents: string) => `<svg xmlns="http://www.w3.org/2000/svg">${contents}</svg>\n`;
const tree = drawing('<circle r="9"/>');

export async function plantLibrary(
  hub: Installation,
  cookie: string,
  project: string,
): Promise<PlantedLibrary> {
  await withDashboard(
    hub.url,
    (client) => client.SetPreferences({ patch: { libraryScripts: true } }),
    { cookie },
  );

  const old = await plantItem(hub, cookie, oldMap);
  const map = await plantItem(hub, cookie, mapIn(project));

  const guide = await plantItem(hub, cookie, {
    title: "Field guide",
    project,
    folder: "Guides",
    pinned: true,
    archived: null,
    pageStorage: [["season", "autumn"]],
    versions: [
      { "index.html": page("Spring"), "photos/tree.svg": tree, "notes.txt": "Prune in July\n" },
      { "index.html": page("Summer"), "photos/tree.svg": tree },
      {
        "index.html": page("Autumn"),
        "photos/tree.svg": tree,
        "photos/gate #1.svg": drawing('<path d="M0 0h9"/>'),
      },
    ],
    trashedVersions: [2],
    trashed: false,
  });

  const firstGuide = await plantItem(hub, cookie, {
    ...unremarkable,
    title: "First guide",
    project,
    folder: "Guides",
    archived: { reason: "The new guide covers it", replacement: guide.item },
    versions: [{ "guide.md": "# Trees\n" }],
  });

  const plan = await plantItem(hub, cookie, {
    ...unremarkable,
    title: "Spring/summer plan",
    project,
    folder: "Plans",
    versions: [{ "plan.md": "Plant pears\n" }, { "plan.md": "Plant pears and plums\n" }],
    trashedVersions: [1],
  });

  const labels = await plantItem(hub, cookie, {
    ...unremarkable,
    title: "Tree labels",
    project,
    versions: [
      { "front.svg": drawing("<text>Pear</text>"), "back.svg": drawing("<text>Row 3</text>") },
      { "front.svg": drawing("<text>Plum</text>") },
    ],
  });

  const seeds = await plantItem(hub, cookie, {
    ...unremarkable,
    title: "Seed list",
    project: null,
    versions: [{ "seeds.csv": "pear,12\n" }],
  });

  return [old, map, guide, firstGuide, plan, labels, seeds];
}

async function checkVersion(
  hub: Installation,
  cookie: string,
  { item, title }: PlantedItem,
  version: number,
  files: Files,
) {
  const { shown } = await asOwner(hub, cookie, (client) =>
    client("LibraryItem", { item, version }),
  );

  assert.deepEqual(
    shown.files.map(({ path }) => path).toSorted(),
    Object.keys(files).toSorted(),
    `Version ${version} of ${title} has other files`,
  );

  for (const [path, contents] of Object.entries(files)) {
    const file = await fetch(`${hub.url}/library-files/${item}/${version}/${addressOf(path)}`, {
      headers: { cookie },
    });

    assert(file.ok, `The Library didn't serve ${path} from version ${version} of ${title}`);
    assert.equal(await file.text(), contents, `The Library changed ${path} in ${title}`);
  }
}

async function checkItem(hub: Installation, cookie: string, planted: PlantedItem) {
  const {
    item,
    versions,
    trashedVersions,
    pageStorage,
    trashed,
    leftOutOfLaterSaves: _,
    ...details
  } = planted;

  const saved = versions.map((files, index) => ({ version: index + 1, files }));

  const found = await asOwner(hub, cookie, (client) => client("LibraryItem", { item }));

  assert.deepEqual(
    {
      title: found.title,
      project: found.project,
      folder: found.folder,
      pinned: found.pinned,
      archived: found.archived
        ? { reason: found.archived.reason, replacement: found.archived.replacement?.item }
        : null,
      lastVersion: found.lastVersion,
      versions: found.versions.map(({ version }) => version).toSorted((a, b) => a - b),
    },
    {
      ...details,
      lastVersion: versions.length,
      versions: saved
        .map(({ version }) => version)
        .filter((version) => !trashedVersions.includes(version)),
    },
    `${planted.title} isn't as it was saved`,
  );

  const revision = pageStorage.length;

  for (const entry of pageStorage) {
    assert.equal(
      await setPageValue(hub, cookie, item, entry, revision),
      revision,
      `${planted.title} lost a saved page value`,
    );
  }

  for (const { version, files } of saved) {
    await checkVersion(hub, cookie, planted, version, files);
  }
}

const namesNow = new Map([
  ["Old map", "Old map.txt"],
  ["Orchard map", "Orchard map.txt"],
  ["First guide", "First guide.md"],
  ["Spring/summer plan", "Spring-summer plan.md"],
  ["Seed list", "Seed list.csv"],
]);

export async function checkLibrary(hub: Installation, cookie: string, planted: PlantedLibrary) {
  const library = planted.map((item) => ({
    ...item,
    title: namesNow.get(item.title) ?? item.title,
  }));

  for (const item of library) {
    await checkItem(hub, cookie, item);
  }

  const { items } = await asOwner(hub, cookie, (client) =>
    client("LibraryItems", { sort: { by: "title", descending: false } }),
  );

  assert.deepEqual(
    items.map(({ title }) => title).toSorted(),
    library
      .filter(({ archived, trashed }) => archived === null && !trashed)
      .map(({ title }) => title)
      .toSorted(),
  );

  const trash = await asOwner(hub, cookie, (client) => client("LibraryTrash", {}));

  assert.deepEqual(
    trash.map(({ title, version }) => `${title} ${version ?? "whole"}`).toSorted(),
    library
      .flatMap(({ title, trashedVersions, trashed, leftOutOfLaterSaves = [] }) => [
        ...(trashed ? [`${title} whole`] : []),
        ...trashedVersions.map((version) => `${title} ${version}`),
        ...leftOutOfLaterSaves.map((path) => `${path} whole`),
      ])
      .toSorted(),
    "The Trash isn't as it was",
  );
}
