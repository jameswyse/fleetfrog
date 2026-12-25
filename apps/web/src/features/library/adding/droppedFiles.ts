import { Effect, Predicate, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

import { maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";

import { inOrder, isLeftOut, type Choice, type ChosenFile } from "./chosenFiles.ts";

const isFolder = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry => entry.isDirectory;
const isFile = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;

const fileOf = (entry: FileSystemFileEntry) =>
  new Promise<File>((resolve, reject) => {
    entry.file(resolve, reject);
  });

async function* entriesIn(folder: FileSystemDirectoryEntry) {
  const reader = folder.createReader();

  const nextEntries = () =>
    new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });

  for (let batch = await nextEntries(); batch.length > 0; batch = await nextEntries()) {
    yield* batch;
  }
}

type Dropped = FileSystemEntry | File;

export async function filesIn(dropped: readonly Dropped[]): Promise<Choice> {
  const files: ChosenFile[] = [];
  const waiting = [...dropped];
  let leftOut = false;

  for (const item of waiting) {
    const path = item instanceof File ? item.name : item.fullPath.slice(1);

    if (isLeftOut(path)) {
      leftOut = true;
    } else if (item instanceof File) {
      files.push({ path, file: item });
    } else if (isFile(item)) {
      files.push({ path, file: await fileOf(item) });
    } else if (isFolder(item)) {
      for await (const inside of entriesIn(item)) {
        waiting.push(inside);
      }
    }

    if (files.length > maximumFiles) {
      break;
    }
  }

  return { files: inOrder(files), leftOut };
}

export const droppedFiles = Mount.makeStream("DroppedFiles", {}, (target: HTMLElement) =>
  Stream.callback<readonly Dropped[]>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = new AbortController();

        target.addEventListener(
          "drop",
          ({ dataTransfer }) => {
            Queue.offerUnsafe(
              queue,
              Array.from(
                dataTransfer?.items ?? [],
                (item) => item.webkitGetAsEntry() ?? item.getAsFile(),
              ).filter(Predicate.isNotNull),
            );
          },
          { signal: listener.signal },
        );

        return listener;
      }),
      (listener) => Effect.sync(() => listener.abort()),
    ).pipe(Effect.andThen(Effect.never)),
  ).pipe(
    Stream.mapEffect((entries) =>
      Effect.option(
        Effect.tryPromise({ try: () => filesIn(entries), catch: () => "Unreadable" as const }),
      ),
    ),
  ),
);
