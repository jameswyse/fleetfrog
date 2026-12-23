import { Effect, Latch, Ref } from "effect";

import { LibraryRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { leadOf, mediaTypeOf, type LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import {
  LibraryItemMissing,
  LibraryVersionMissing,
  type FilesUnavailable,
  type LibraryItem,
  type LibraryListing,
  type LibraryRead,
} from "@fleetfrog/protocol/library/libraryItem";

import {
  makeTestHub,
  noLibrary,
  orchard,
  pumpSession,
  studio,
  workshop,
} from "../sessions/testSessions.ts";

const client = "0f0f7f8e-3f0a-4a53-9d5e-2d8f4b7f1c22";

type Version = LibraryItem["versions"][number];
type Files = LibraryItem["shown"]["files"];

export interface TestItem {
  readonly item: string;
  readonly title: string;
  readonly project: string | null;
  readonly kind: LibraryKind;
  readonly excerpt: string | null;
  readonly versions: readonly [Version, ...Version[]];
  readonly files: Files;
}

export const itemId = (index: number) =>
  `c1f9f1a2-51a5-4f0e-8f0c-${String(index).padStart(12, "0")}`;

export function savedFile(path: string, size = 2_400): Files[number] {
  return { path, size, mediaType: mediaTypeOf(path), sha256: "0".repeat(64), missing: false };
}

export function savedItem(
  index: number,
  changes: Pick<TestItem, "title" | "kind" | "files"> &
    Partial<Pick<TestItem, "project" | "excerpt">> & {
      readonly versions?: number;
      readonly byHand?: boolean;
      readonly result?: NonNullable<LibraryListing["result"]>;
    },
): TestItem {
  const { title, kind, files, project = orchard, excerpt = null, byHand = false, result } = changes;
  const count = changes.versions ?? 1;
  const size = files.reduce((total, file) => total + file.size, 0);

  const versionOf = (version: number): Version => ({
    version,
    kind,
    savedAt: new Date(
      Date.UTC(2026, 8, 1, 6) - index * 7_200_000 - (count - version) * 86_400_000,
    ).toISOString(),
    savedBy: byHand ? null : client,
    source: byHand
      ? null
      : {
          session: pumpSession,
          title: "Which pump suits the orchard?",
          tool: "codex",
          machine: studio,
        },
    size,
    files: files.length,
    filesMissing: files.some(({ missing }) => missing),
    results: result?.version === version ? [result] : [],
  });

  return {
    item: itemId(index),
    title,
    kind,
    project,
    excerpt,
    files,
    versions: [
      versionOf(count),
      ...Array.from({ length: count - 1 }, (_, step) => versionOf(count - 1 - step)),
    ],
  };
}

function listing({ versions, files, ...item }: TestItem): LibraryListing {
  const [latest] = versions;

  const [newestResult = null] = versions.flatMap(({ version, results }) =>
    results.map((result) => ({ ...result, version })),
  );

  return {
    item: item.item,
    title: item.title,
    project: item.project,
    ...latest,
    lead: leadOf(item.kind, files),
    excerpt: item.excerpt,
    preview: false,
    result: newestResult,
  };
}

export const orchardItems: ReadonlyArray<TestItem> = [
  savedItem(1, {
    title: "Connector lid",
    kind: "model",
    files: [savedFile("lid.stl", 412_000), savedFile("lid.step", 98_000)],
    versions: 7,
    result: { record: itemId(901), title: "Fits the connector", confirmed: true, version: 6 },
  }),
  savedItem(2, {
    title: "Pump report",
    kind: "document",
    files: [savedFile("report.md"), savedFile("charts/flow.png")],
    excerpt: "# Pump report\n\nThe diaphragm pump lifts water 40 metres without priming.",
    versions: 2,
  }),
  savedItem(3, {
    title: "Planting checklist",
    kind: "tasks",
    files: [savedFile("planting.md")],
    excerpt: "# Planting\n\n- [x] Test the soil\n- [ ] Order the trees",
    project: workshop,
  }),
  savedItem(4, {
    title: "Site photos",
    kind: "gallery",
    files: [savedFile("north.jpg"), savedFile("south.jpg"), savedFile("shed.jpg")],
    project: null,
    byHand: true,
  }),
];

const order = {
  saved: (item: LibraryListing) => Date.parse(item.savedAt),
  title: (item: LibraryListing) => item.title,
  size: (item: LibraryListing) => item.size,
  files: (item: LibraryListing) => item.files,
};

export const testLibraryHub = Effect.fnUntraced(function* (
  saved: ReadonlyArray<TestItem> = orchardItems,
  pageSize: number = 100,
) {
  const requests: Array<LibraryRead["Items"]> = [];
  const items = yield* Ref.make(saved);
  const unavailable = yield* Ref.make<FilesUnavailable | null>(null);
  const interrupted = yield* Ref.make(false);
  const answering = yield* Latch.make(true);

  const matching = (
    filter: Pick<
      LibraryRead["Neighbours"],
      "text" | "from" | "to" | "projects" | "machines" | "kinds" | "sort"
    >,
  ) =>
    Effect.map(Ref.get(items), (all) => {
      const { text, from, to, projects, machines, kinds, sort } = filter;
      const machineOf = (item: LibraryListing) => item.source?.machine ?? null;
      const key = order[sort.by];

      return all
        .map(listing)
        .filter(
          (item) =>
            (text === undefined || item.title.toLowerCase().includes(text.toLowerCase())) &&
            (from === undefined || item.savedAt >= from) &&
            (to === undefined || item.savedAt < to) &&
            (projects === undefined || projects.includes(item.project)) &&
            (machines === undefined || machines.some((machine) => machine === machineOf(item))) &&
            (kinds === undefined || kinds.includes(item.kind)),
        )
        .toSorted((left, right) => {
          const [a, b] = [key(left), key(right)];
          const ascending = a < b ? -1 : a > b ? 1 : left.item.localeCompare(right.item);

          return sort.descending ? -ascending : ascending;
        });
    });

  const handlers = LibraryRpcs.toLayer({
    ...noLibrary,
    LibraryItems: Effect.fnUntraced(function* (wanted: LibraryRead["Items"]) {
      requests.push(wanted);
      const { after, ...filter } = wanted;
      const found = yield* matching(filter);
      const start = found.findIndex(({ item }) => item === after?.item) + 1;
      const page = found.slice(start, start + pageSize);
      const last = page.at(-1);

      return {
        items: page,
        next:
          last === undefined || start + pageSize >= found.length
            ? null
            : { key: order[filter.sort.by](last), item: last.item },
      };
    }),
    LibraryCounts: ({ text, from, to }) =>
      Effect.map(
        matching({
          ...(text !== undefined && { text }),
          ...(from !== undefined && { from }),
          ...(to !== undefined && { to }),
          sort: { by: "saved", descending: true },
        }),
        (found) =>
          found.map(({ kind, project, source }) => ({
            kind,
            project,
            machine: source?.machine ?? null,
            items: 1,
          })),
      ),
    LibraryItem: Effect.fnUntraced(function* ({ item, version }) {
      yield* answering.await;

      if (yield* Ref.get(interrupted)) {
        return yield* new StorageUnavailable();
      }

      const found = (yield* Ref.get(items)).find((other) => other.item === item);

      if (found === undefined) {
        return yield* new LibraryItemMissing();
      }

      const shown =
        version === undefined
          ? found.versions[0]
          : found.versions.find((other) => other.version === version);

      if (shown === undefined) {
        return yield* new LibraryVersionMissing();
      }

      return {
        item,
        title: found.title,
        project: found.project,
        createdAt: found.versions.at(-1)?.savedAt ?? found.versions[0].savedAt,
        size: found.versions.reduce((total, { size }) => total + size, 0),
        trashedAt: null,
        versions: found.versions,
        shown: {
          version: shown.version,
          lead: leadOf(found.kind, found.files),
          files: found.files,
          preview: false,
        },
      };
    }),
    LibraryNeighbours: Effect.fnUntraced(function* ({ item, ...filter }) {
      yield* answering.await;
      const found = yield* matching(filter);
      const index = found.findIndex((other) => other.item === item);

      return {
        previous: found[index - 1]?.item ?? null,
        next: index === -1 ? null : (found[index + 1]?.item ?? null),
        position: index === -1 ? null : index + 1,
        total: found.length,
      };
    }),
    LibraryStatus: () =>
      Effect.map(Ref.get(unavailable), (reason) => ({
        unavailable: reason,
        maximumFileBytes: 2_000_000_000,
      })),
  });

  const hub = yield* makeTestHub(handlers);

  return { ...hub, listed: requests, items, unavailable, interrupted, answering };
});
