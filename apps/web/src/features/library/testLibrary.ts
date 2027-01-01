import { Array as Arr, Effect, Latch, Layer, Ref } from "effect";

import { LibraryRpcs, LibraryTreeRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import {
  LibraryRefused,
  type LibraryRefusal,
  type LibraryChanged,
} from "@fleetfrog/protocol/library/libraryChanges";
import { leadOf, mediaTypeOf, type LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import {
  LibraryItemMissing,
  LibraryReplacementRefused,
  LibraryUploadClosed,
  LibraryVersionMissing,
  LibraryVersionOutOfDate,
  libraryFileAddress,
  type FilesUnavailable,
  type LibraryItem,
  type LibraryListing,
  type LibraryRead,
  type LibrarySave,
  type LibrarySections,
  type LibraryTarget,
} from "@fleetfrog/protocol/library/libraryItem";

import {
  makeTestHub,
  noTreeHandlers,
  noLibrary,
  orchard,
  pumpSession,
  studio,
  workshop,
} from "../sessions/testSessions.ts";
import { FileUpload, UploadInterrupted, type FileToSend } from "./adding/FileUpload.ts";

import type { LibraryEntry, LibraryTreeRead } from "@fleetfrog/protocol/library/libraryEntries";

import type { TrashedEntry } from "./trash/trashedEntry.ts";

const client = "0f0f7f8e-3f0a-4a53-9d5e-2d8f4b7f1c22";

type Version = LibraryItem["versions"][number];
type Files = LibraryItem["shown"]["files"];

interface TestItem {
  readonly item: string;
  readonly title: string;
  readonly project: string | null;
  readonly kind: LibraryKind;
  readonly excerpt: string | null;
  readonly versions: readonly [Version, ...Version[]];
  readonly files: Files;
  readonly earlierFiles?: ReadonlyMap<number, Files>;
  readonly folder: string | null;
  readonly pinned: boolean;
}

export const itemId = (index: number) =>
  `c1f9f1a2-51a5-4f0e-8f0c-${String(index).padStart(12, "0")}`;

const addedIndex = 50;
export const addedItem = itemId(addedIndex);

export function savedFile(path: string, size = 2_400, digit = "0"): Files[number] {
  return { path, size, mediaType: mediaTypeOf(path), sha256: digit.repeat(64), missing: false };
}

export function savedItem(
  index: number,
  changes: Pick<TestItem, "title" | "kind" | "files"> &
    Partial<Pick<TestItem, "project" | "excerpt" | "folder" | "pinned">> & {
      readonly versions?: number;
      readonly byHand?: boolean;
      readonly reportedOrigin?: NonNullable<Version["reportedOrigin"]>;
      readonly machine?: string;
    },
): TestItem {
  const { title, kind, files, project = orchard, excerpt = null, byHand = false } = changes;
  const { folder = null, pinned = false, machine = studio } = changes;
  const count = changes.versions ?? 1;
  const size = files.reduce((total, file) => total + file.size, 0);

  const versionOf = (version: number): Version => ({
    version,
    kind,
    savedAt: new Date(
      Date.UTC(2026, 8, 1, 6) - index * 7_200_000 - (count - version) * 86_400_000,
    ).toISOString(),
    savedBy: byHand ? null : client,
    ...(changes.reportedOrigin && { reportedOrigin: changes.reportedOrigin }),
    source:
      byHand || changes.reportedOrigin
        ? null
        : {
            session: pumpSession,
            title: "Which pump suits the orchard?",
            tool: "codex",
            machine,
            from: 501,
          },
    size,
    files: files.length,
    filesMissing: files.some(({ missing }) => missing),
  });

  return {
    item: itemId(index),
    title,
    kind,
    project,
    excerpt,
    files,
    folder,
    pinned,
    versions: [
      versionOf(count),
      ...Array.from({ length: count - 1 }, (_, step) => versionOf(count - 1 - step)),
    ],
  };
}

export const withVersion = (item: TestItem, files: Files): TestItem => ({
  ...item,
  files,
  earlierFiles: new Map([...(item.earlierFiles ?? []), [item.versions[0].version, item.files]]),
  versions: [{ ...item.versions[0], version: item.versions[0].version + 1 }, ...item.versions],
});

export function listing({ versions, files, earlierFiles: _, ...item }: TestItem): LibraryListing {
  const [latest] = versions;

  return {
    item: item.item,
    title: item.title,
    project: item.project,
    folder: item.folder,
    pinned: item.pinned,
    ...latest,
    lead: leadOf(item.kind, files),
    excerpt: item.excerpt,
    preview: false,
  };
}

export const testEntry = (row: LibraryListing): LibraryEntry => {
  const {
    item,
    title,
    project,
    folder,
    pinned,
    savedAt,
    version,
    kind,
    size,
    files,
    filesMissing,
    source,
    savedBy,
    reportedOrigin,
    lead,
    excerpt,
    preview,
    archived,
  } = row;

  return {
    id: item,
    name: title,
    project,
    parent: itemId(999),
    pinned,
    description: null,
    folder: null,
    path: [...(project === orchard ? ["Orchard"] : []), ...(folder ? [folder] : [])],
    changedAt: savedAt,
    opened: null,
    ...(archived && { archived }),
    contents: {
      version,
      kind,
      size,
      files,
      missing: filesMissing,
      saved: {
        change: item,
        at: savedAt,
        note: null,
        by: { client: savedBy, source, ...(reportedOrigin && { reportedOrigin }) },
      },
      lead,
      excerpt,
      preview,
    },
  };
};

export const orchardItems: ReadonlyArray<TestItem> = [
  savedItem(1, {
    title: "Connector lid",
    kind: "model",
    files: [savedFile("lid.stl", 412_000), savedFile("lid.step", 98_000)],
    versions: 7,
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

const includes = (searched: string | null, text: string) =>
  searched?.toLowerCase().includes(text.toLowerCase()) === true;

function matchedBy(item: LibraryListing, text: string | undefined): LibraryListing | null {
  if (text === undefined || includes(item.title, text)) {
    return item;
  }

  const line = item.excerpt?.split("\n").find((candidate) => includes(candidate, text));

  return line === undefined
    ? null
    : { ...item, match: { version: item.version, path: item.lead.path, line } };
}

const longerThanAnyTime = 1e14;

const order = {
  saved: ({ match, savedAt }: LibraryListing) =>
    (match === undefined ? longerThanAnyTime : 0) + Date.parse(savedAt),
  title: (item: LibraryListing) => item.title,
  size: (item: LibraryListing) => item.size,
  files: (item: LibraryListing) => item.files,
};

function sectionOf({ pinned, folder }: LibraryListing, sections?: LibrarySections) {
  if (sections === undefined) {
    return "";
  }

  if (pinned) {
    return "0";
  }

  return sections === "folder" && folder !== null ? "1" + folder.toLowerCase() : "2";
}

interface Archive {
  readonly item: string;
  readonly reason: string | null;
  readonly replacement: string | null;
  readonly by: { readonly label: string } | null;
}

export const archivedByAgent = (
  item: string,
  { reason = null, replacement = null }: Partial<Pick<Archive, "reason" | "replacement">> = {},
): Archive => ({ item, reason, replacement, by: { label: "Laptop" } });

function describeArchive(
  all: ReadonlyArray<TestItem>,
  archives: ReadonlyArray<Archive>,
  item: string,
) {
  const archive = archives.find((candidate) => candidate.item === item);

  if (!archive) {
    return {};
  }

  const { by, reason } = archive;
  const replacement = all.find((candidate) => candidate.item === archive.replacement);

  return {
    archived: {
      at: "2026-09-01T05:00:00.000Z",
      reason,
      by,
      source:
        by === null
          ? null
          : {
              session: pumpSession,
              title: "Which pump suits the orchard?",
              tool: "codex" as const,
              machine: studio,
              from: 501,
            },
      replacement: replacement
        ? {
            item: replacement.item,
            title: replacement.title,
            archived: archives.some((other) => other.item === replacement.item),
          }
        : null,
    },
  };
}

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

const keptFile = (item: TestItem | undefined, wanted: LibrarySave["files"][number]) =>
  item?.files.find(({ path, sha256 }) => path === wanted.path && sha256 === wanted.sha256);

export const erasedFolder = itemId(404);

export const testLibraryHub = Effect.fnUntraced(function* (
  saved: ReadonlyArray<TestItem> = orchardItems,
  pageSize: number = 100,
) {
  const requests: Array<LibraryRead["Items"]> = [];
  const undoRefusal = yield* Ref.make<LibraryRefusal | null>(null);
  const archivedFolder = yield* Ref.make<{ id: string; name: string } | null>(null);
  const undoPreviews: boolean[] = [];
  const undone = new Set<string>();
  const undoReplyLost = yield* Ref.make(false);
  const versionReader = yield* Ref.make<{ client: string; label: string } | null>(null);
  const interruptedMove = yield* Ref.make(false);
  const moved: string[] = [];
  const parents = new Map<string, string>();
  const descriptions = new Map<string, string | null>();
  const edits: string[] = [];
  const nested = saved.find((item) => item.folder)?.folder?.split("/") ?? [];
  const nestedId = itemId(998 - nested.length);

  const testFolder = (
    index: number,
    name: string,
    parent: string | null,
    project: string | null,
  ) => ({
    id: itemId(index),
    name,
    parent,
    project,
    changedAt: "2026-01-03T00:00:00.000Z",
    description: null,
    archived: false,
    pinned: false,
    keepTogether: false,
    opensTo: null,
    files: 0,
  });

  const folderReads: Array<LibraryTreeRead["Folder"]> = [];
  const items = yield* Ref.make(saved);
  const unavailable = yield* Ref.make<FilesUnavailable | null>(null);
  const interrupted = yield* Ref.make(false);
  const trashInterrupted = yield* Ref.make(false);
  const answering = yield* Latch.make(true);
  const organizing = yield* Latch.make(true);
  const laterPages = yield* Latch.make(true);

  const trashed = yield* Ref.make<
    ReadonlyArray<
      LibraryTarget & { readonly trashedAt?: string; readonly folder?: TrashedEntry["folder"] }
    >
  >([]);

  const archives = yield* Ref.make<ReadonlyArray<Archive>>([]);
  const icons = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  const saves: LibrarySave[] = [];
  const cancelled: string[] = [];
  const received = new Map<string, Set<string>>();
  const finished = new Map<string, { readonly item: string; readonly version: number }>();
  const texts = new Map<string, string>();
  const failing = yield* Ref.make<ReadonlyArray<string>>([]);
  const publishedMeanwhile = yield* Ref.make(false);

  const isTrashed = (targets: ReadonlyArray<LibraryTarget>, item: string) =>
    targets.some((target) => target.item === item && target.version === null);

  const matching = (
    filter: Pick<
      LibraryRead["Neighbours"],
      | "text"
      | "from"
      | "to"
      | "projects"
      | "machines"
      | "kinds"
      | "folders"
      | "sort"
      | "sections"
      | "archived"
    >,
  ) =>
    Effect.map(Effect.all([Ref.get(items), Ref.get(trashed), Ref.get(archives)]), (state) => {
      const [all, targets, archived] = state;
      const { text, from, to, projects, machines, kinds, folders, sort, sections } = filter;

      const machineOf = (item: LibraryListing) =>
        item.source?.machine ?? item.reportedOrigin?.machine ?? null;

      const key = order[sort.by];

      return all
        .filter(({ item }) => !isTrashed(targets, item))
        .flatMap(
          (item) =>
            matchedBy({ ...listing(item), ...describeArchive(all, archived, item.item) }, text) ??
            [],
        )
        .filter(
          (item) =>
            (item.archived !== undefined) === (filter.archived === true) &&
            (from === undefined || item.savedAt >= from) &&
            (to === undefined || item.savedAt < to) &&
            (projects === undefined || projects.includes(item.project)) &&
            (machines === undefined || machines.some((machine) => machine === machineOf(item))) &&
            (folders === undefined || folders.includes(item.folder)) &&
            (kinds === undefined || kinds.includes(item.kind)),
        )
        .toSorted((left, right) => {
          const [first, second] = [sectionOf(left, sections), sectionOf(right, sections)];

          if (first !== second) {
            return first < second ? -1 : 1;
          }

          const [a, b] = [key(left), key(right)];
          const ascending = a < b ? -1 : a > b ? 1 : left.item.localeCompare(right.item);

          return sort.descending ? -ascending : ascending;
        });
    });

  const itemFor = (to: LibrarySave["to"]) =>
    Effect.map(Ref.get(items), (all) =>
      to._tag === "Version" ? all.find(({ item }) => item === to.item) : undefined,
    );

  const handlers = LibraryRpcs.toLayer({
    ...noLibrary,
    LibraryItems: Effect.fnUntraced(function* (wanted: LibraryRead["Items"]) {
      yield* answering.await;
      requests.push(wanted);

      if (yield* Ref.get(interrupted)) {
        return yield* new StorageUnavailable();
      }

      const { after, limit: _limit, ...filter } = wanted;
      const found = yield* matching(filter);
      const start = found.findIndex(({ item }) => item === after?.item) + 1;
      const size = Math.min(pageSize, wanted.limit ?? pageSize);
      const page = found.slice(start, start + size);
      const last = page.at(-1);

      return {
        items: page,
        ...(!filter.archived && {
          archived: (yield* matching({ ...filter, archived: true })).length,
        }),
        next:
          last === undefined || start + size >= found.length
            ? null
            : { key: order[filter.sort.by](last), item: last.item },
      };
    }),
    LibraryCounts: ({ text, from, to, archived }) =>
      Effect.map(
        matching({
          ...(text !== undefined && { text }),
          ...(from !== undefined && { from }),
          ...(to !== undefined && { to }),
          ...(archived !== undefined && { archived }),
          sort: { by: "saved", descending: true },
        }),
        (found) =>
          found.map(({ kind, project, folder, source, reportedOrigin, savedAt }) => ({
            kind,
            project,
            folder,
            machine: source?.machine ?? reportedOrigin?.machine ?? null,
            items: 1,
            latest: savedAt,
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

      const targets = yield* Ref.get(trashed);

      const versions = found.versions.filter(
        (other) =>
          !targets.some((target) => target.item === item && target.version === other.version),
      );

      const shown =
        version === undefined
          ? versions[0]
          : found.versions.find((other) => other.version === version);

      if (shown === undefined || !Arr.isReadonlyArrayNonEmpty(versions)) {
        return yield* new LibraryVersionMissing();
      }

      const files = found.earlierFiles?.get(shown.version) ?? found.files;

      return {
        item,
        title: found.title,
        project: found.project,
        folder: found.folder,
        pinned: found.pinned,
        createdAt: found.versions.at(-1)?.savedAt ?? found.versions[0].savedAt,
        size: found.versions.reduce((total, { size }) => total + size, 0),
        trashedAt: isTrashed(targets, item) ? "2026-09-01T07:00:00.000Z" : null,
        lastVersion: found.versions[0].version,
        versions,
        ...(!versions.includes(shown) && { trashedVersion: shown }),
        ...describeArchive(yield* Ref.get(items), yield* Ref.get(archives), item),
        shown: {
          version: shown.version,
          lead: leadOf(found.kind, files),
          files,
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
    StartLibrarySave: (input) =>
      Effect.gen(function* () {
        const { save, to, files } = input;
        const done = finished.get(save);

        if (done !== undefined) {
          return { _tag: "Saved" as const, save, ...done };
        }

        const current = yield* itemFor(to);

        if (to._tag === "Version") {
          const latest = current?.versions[0].version ?? 1;

          if (latest !== to.expectedVersion) {
            return yield* new LibraryVersionOutOfDate({ latest });
          }
        }

        saves.push(input);

        const waiting = files.filter(
          (file) => !received.get(save)?.has(file.path) && keptFile(current, file) === undefined,
        );

        return {
          _tag: "Uploading" as const,
          save,
          item: current?.item ?? addedItem,
          address: `/uploads/${save}`,
          expiresAt: "2026-09-02T06:00:00.000Z",
          waiting: waiting.map(({ path }) => path),
        };
      }),
    CancelLibrarySave: ({ save }) => Effect.sync(() => void cancelled.push(save)),
    LibraryTrash: Effect.fnUntraced(function* () {
      if (yield* Ref.get(trashInterrupted)) {
        return yield* new StorageUnavailable();
      }

      return yield* Effect.map(Effect.all([Ref.get(items), Ref.get(trashed)]), ([all, targets]) =>
        targets.flatMap((target) =>
          all
            .filter((other) => other.item === target.item)
            .map(({ title, kind, project, versions }) => ({
              title,
              path: [],
              kind,
              project,
              size: 1_000,
              versions: versions.length,
              trashedAt: "2026-09-01T07:00:00.000Z",
              erasedAfter: "2026-10-01T07:00:00.000Z",
              folder: null,
              ...target,
            })),
        ),
      );
    }),
    ArchiveLibraryItem: Effect.fnUntraced(function* (archiving) {
      yield* answering.await;

      if ((yield* Ref.get(archives)).some(({ item }) => item === archiving.replacement)) {
        return yield* new LibraryReplacementRefused({ because: "Archived" });
      }

      const { item, reason = null, replacement = null } = archiving;
      yield* Ref.update(archives, (all) => [...all, { item, reason, replacement, by: null }]);

      return { item, archive: itemId(900), status: "ArchivedInLibrary" as const };
    }),
    UnarchiveLibraryItem: ({ item }) =>
      Ref.update(archives, (all) => all.filter((archive) => archive.item !== item)),
    RenameLibraryFolder: ({ project, folder, name }) =>
      Ref.update(items, (all) =>
        all.map((entry) =>
          entry.project === project && entry.folder === folder ? { ...entry, folder: name } : entry,
        ),
      ),
    EditLibraryItem: Effect.fnUntraced(function* ({ item, ...edit }) {
      yield* answering.await;
      const found = (yield* Ref.get(items)).find((other) => other.item === item);

      if (found === undefined) {
        return yield* new LibraryItemMissing();
      }

      const { title, project, folder, pinned } = { ...found, ...edit };
      const place = { title, project, folder, pinned };

      return yield* Ref.update(items, (all) =>
        all.map((other) => (other.item === item ? { ...other, ...place } : other)),
      );
    }),
    TrashFromLibrary: (target) =>
      answering.await.pipe(Effect.andThen(Ref.update(trashed, (targets) => [...targets, target]))),
  });

  const receive = Effect.fnUntraced(function* (address: string, file: File) {
    const [, , save = "", ...folders] = address.split("/");
    const path = folders.map(decodeURIComponent).join("/");
    const paths = (received.get(save) ?? new Set()).add(path);
    received.set(save, paths);
    const started = saves.find((start) => start.save === save);

    if (started === undefined) {
      return;
    }

    const { to } = started;
    const current = yield* itemFor(to);
    const item = current?.item ?? addedItem;
    const version = (current?.versions[0].version ?? 0) + 1;
    texts.set(
      libraryFileAddress(item, version, path),
      decoder.decode(yield* Effect.promise(() => file.arrayBuffer())),
    );

    if (
      !finished.has(save) &&
      started.files.every((wanted) => paths.has(wanted.path) || keptFile(current, wanted))
    ) {
      finished.set(save, { item, version });

      const files = Arr.map(
        started.files,
        (wanted) =>
          keptFile(current, wanted) ?? savedFile(wanted.path, wanted.size, String(version % 10)),
      );

      yield* Ref.update(items, (all) =>
        to._tag === "Version"
          ? all.map((other) => (other.item === to.item ? withVersion(other, files) : other))
          : [
              savedItem(addedIndex, {
                title: to.title,
                kind: "document",
                files,
              }),
              ...all,
            ],
      );
    }
  });

  const uploads = Layer.succeed(FileUpload, {
    send: Effect.fnUntraced(function* ({ address, file }: FileToSend) {
      if ((yield* Ref.get(failing)).includes(file.name)) {
        return yield* new UploadInterrupted({ cause: "The connection was lost." });
      }

      yield* receive(address, file);

      return yield* (yield* Ref.getAndSet(publishedMeanwhile, false))
        ? new LibraryUploadClosed()
        : Effect.void;
    }),
  });

  const newest = { by: "saved", descending: true } as const;

  const tree = LibraryTreeRpcs.toLayer({
    ...noTreeHandlers,
    UndoInLibrary: ({ change, undo, preview = false }) =>
      Effect.gen(function* () {
        undoPreviews.push(preview);

        if (undone.has(change)) {
          return { change, preview, results: [] };
        }

        if (undone.size > 0) {
          return yield* new LibraryRefused({
            reason: { _tag: "ChangedSince", entries: [{ id: undo, name: "Pump report" }] },
          });
        }

        if (yield* Ref.get(interruptedMove)) {
          return yield* new StorageUnavailable();
        }

        const reason = yield* Ref.get(undoRefusal);

        if (reason) {
          return yield* new LibraryRefused({ reason });
        }

        if (!preview) {
          undone.add(change);

          if (yield* Ref.getAndSet(undoReplyLost, false)) {
            return yield* new StorageUnavailable();
          }
        }

        return { change, preview, results: [] };
      }),
    OrganizeLibrary: ({ change, preview = false, steps }) =>
      Effect.gen(function* () {
        yield* organizing.await;
        const inside = yield* Ref.get(archivedFolder);

        if (inside && steps.some((step) => step._tag === "Unarchive" && !step.to)) {
          return yield* new LibraryRefused({ reason: { _tag: "FolderGone", id: inside.id } });
        }

        const results: Array<LibraryChanged["results"][number]> = [];

        for (const step of steps) {
          if (!preview) {
            edits.push(step._tag);
          }

          if (
            step._tag === "Move" ||
            ((step._tag === "Restore" || step._tag === "Unarchive") && step.to)
          ) {
            if (!preview) {
              moved.push(step.id);

              if (step.to && "folder" in step.to) {
                parents.set(step.id, step.to.folder);
              }
            }

            if (
              step.to &&
              "folder" in step.to &&
              step.to.folder === itemId(998) &&
              (yield* Ref.get(undoRefusal))
            ) {
              results.push({
                id: step.id,
                name: "Report",
                files: 1,
                path: ["Orchard"],
                newReaders: [{ client, label: "Orchard team" }],
              });
            }

            continue;
          }

          if (step._tag === "Describe") {
            descriptions.set(step.id, step.description);
            continue;
          }

          if (step._tag === "SetIcon") {
            continue;
          }

          if (step._tag !== "Restore") {
            return yield* Effect.die(new Error("Expected a restore"));
          }

          const reader = yield* Ref.get(versionReader);

          if (step.version !== undefined && reader) {
            results.push({
              id: step.id,
              name: "Connector lid",
              files: 2,
              path: ["Orchard"],
              newReaders: [reader],
            });
          }

          if (!preview) {
            yield* Ref.update(trashed, (targets) =>
              targets.filter(
                (target) => target.item !== step.id || target.version !== (step.version ?? null),
              ),
            );
          }
        }

        return { change, preview, results };
      }),
    LibraryAuthors: () => Effect.succeed([]),
    MarkLibraryOpened: () => Effect.void,
    LibraryFolders: () =>
      Effect.map(Effect.all([Ref.get(undoRefusal), Ref.get(archivedFolder)]), ([refused, put]) => [
        testFolder(999, "Unsorted", null, null),
        ...(refused || nested.length > 0 ? [testFolder(998, "Orchard", null, orchard)] : []),
        ...nested.map((name, i) => testFolder(997 - i, name, itemId(998 - i), orchard)),
        ...(put ? [{ ...testFolder(990, put.name, null, null), id: put.id, archived: true }] : []),
      ]),
    OpenFromLibrary: ({ id }) =>
      Effect.gen(function* () {
        yield* answering.await;

        if (yield* Ref.get(interruptedMove)) {
          return yield* new StorageUnavailable();
        }

        const item = (yield* Ref.get(items)).find((candidate) => candidate.item === id);

        if (!item) {
          return yield* new LibraryItemMissing();
        }

        const row = {
          ...listing(item),
          ...describeArchive(yield* Ref.get(items), yield* Ref.get(archives), id),
        };

        return {
          entry: {
            ...testEntry(row),
            description: descriptions.get(id) ?? null,
            parent: parents.get(id) ?? (item.folder ? nestedId : itemId(999)),
          },
          shown: null,
          versions: [],
          createdAt: row.savedAt,
          trashedAt: isTrashed(yield* Ref.get(trashed), id) ? "2026-09-01T07:00:00.000Z" : null,
        };
      }),
    RecentInLibrary: () =>
      Effect.gen(function* () {
        yield* answering.await;
        requests.push({ sort: newest });

        if (yield* Ref.get(interrupted)) {
          return yield* new StorageUnavailable();
        }

        const chosen = yield* Ref.get(icons);

        return (yield* matching({ sort: newest })).slice(0, 100).map((row) => {
          const icon = chosen.get(row.item);

          return {
            at: row.savedAt,
            why: "saved" as const,
            entries: [{ ...testEntry(row), ...(icon && { icon }) }] as const,
          };
        });
      }),
    LibraryFolder: (input) =>
      Effect.gen(function* () {
        const { in: place, archived, sort, after } = input;
        folderReads.push(input);

        if (!place) {
          return { folder: null, entries: [], archived: 0, next: null };
        }

        if ("folder" in place && place.folder === erasedFolder) {
          return yield* new LibraryItemMissing();
        }

        yield* answering.await;

        if (yield* Ref.get(interrupted)) {
          return yield* new StorageUnavailable();
        }

        const by = ({ name: "title", size: "size", changed: "saved" } as const)[sort.by];

        const rows = (yield* matching({
          sort: { by, descending: sort.descending },
          ...(archived && { archived }),
          ...("project" in place && { projects: [place.project] }),
        })).toSorted((a, b) => Number(b.pinned) - Number(a.pinned));

        if (after) {
          yield* laterPages.await;
        }

        const start = after ? rows.findIndex((row) => row.item === after.id) + 1 : 0;
        const page = rows.slice(start, start + pageSize);
        const last = page.at(-1);

        const nestedLevel =
          "folder" in place ? nested.findIndex((_, i) => itemId(997 - i) === place.folder) : -1;

        return {
          folder:
            "folder" in place
              ? {
                  id: place.folder,
                  name:
                    nested[nestedLevel] ?? (place.folder === itemId(999) ? "Unsorted" : "Guides"),
                  description: null,
                  parent: nestedLevel >= 0 ? itemId(998 - nestedLevel) : null,
                  project: nestedLevel >= 0 ? orchard : null,
                  path: nestedLevel >= 0 ? ["Orchard", ...nested.slice(0, nestedLevel)] : [],
                  pinned: false,
                  changedAt: "2026-01-03T00:00:00.000Z",
                  opened: null,
                  folder: { keepTogether: false, opensTo: null, files: rows.length, archived: 0 },
                  contents: null,
                }
              : null,
          entries: page.map(testEntry),
          archived: 0,
          next:
            last && start + pageSize < rows.length
              ? { id: last.item, rank: last.pinned ? 0 : 2, key: order[by](last) }
              : null,
        };
      }),
    SearchLibrary: (input) =>
      Effect.gen(function* () {
        yield* answering.await;
        const { after, sort, ...options } = input;

        const by = ({ name: "title", size: "size", changed: "saved" } as const)[
          sort?.by ?? "changed"
        ];

        const filter = {
          ...options,
          sort: sort ? { by, descending: sort.descending } : newest,
          ...(input.in && "project" in input.in && { projects: [input.in.project] as const }),
          ...(input.in &&
            "folder" in input.in &&
            input.in.folder === nestedId && {
              folders: [nested.join("/")] as const,
            }),
        };

        requests.push(filter);
        const rows = yield* matching(filter);

        const found = rows.filter((row) => !input.pinned || row.pinned);
        const start = after ? found.findIndex((row) => row.item === after.id) + 1 : 0;
        const page = found.slice(start, start + pageSize);
        const last = page.at(-1);

        if (after) {
          yield* laterPages.await;
        }

        const entries = page.map((row) => ({
          ...testEntry(row),
          ...(row.match && { match: row.match }),
        }));

        return {
          entries,
          archived: (yield* matching({ ...filter, archived: true })).length,
          next:
            last && start + pageSize < found.length
              ? { id: last.item, rank: 0, key: order[by](last) }
              : null,
        };
      }),
    SaveToLibrary: ({ save, into, files }) =>
      Effect.sync(() => {
        const created = into && "create" in into ? into.create : null;
        const title = created?.name ?? files[0].path.replace(/\.[^.]+$/u, "");

        if (finished.has(save)) {
          return {
            _tag: "Saved" as const,
            save,
            folder: created ? { id: addedItem, version: 1 } : null,
            files: [{ id: addedItem, name: title, version: 1 }],
          };
        }

        saves.push({
          save,
          to: { _tag: "New", title, project: into && "project" in into ? into.project : null },
          files,
        });

        return {
          _tag: "Uploading" as const,
          save,
          address: "/uploads/" + save,
          expiresAt: "2026-09-02T06:00:00.000Z",
          waiting: files.filter((file) => !received.get(save)?.has(file.path)).map((f) => f.path),
        };
      }),
  });

  const hub = yield* makeTestHub(handlers, undefined, tree);

  return {
    ...hub,
    uploads,
    saves,
    cancelled,
    failing,
    publishedMeanwhile,
    texts,
    trashed,
    archives,
    icons,
    laterPages,
    listed: requests,
    folderReads,
    undoRefusal,
    archivedFolder,
    undoPreviews,
    undoReplyLost,
    versionReader,
    interruptedMove,
    moved,
    edits,
    items,
    unavailable,
    interrupted,
    trashInterrupted,
    answering,
    organizing,
  };
});
