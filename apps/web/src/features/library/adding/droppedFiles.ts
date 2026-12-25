import { Effect, Predicate, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

import { maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";

import { inOrder, isHidden, type Choice, type ChosenFile } from "./chosenFiles.ts";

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

export async function filesIn(dropped: readonly FileSystemEntry[]): Promise<Choice> {
  const files: ChosenFile[] = [];
  const waiting = [...dropped];
  let leftOut = false;

  for (const entry of waiting) {
    if (isFile(entry)) {
      files.push({ path: entry.fullPath.slice(1), file: await fileOf(entry) });
    } else if (isFolder(entry)) {
      for await (const inside of entriesIn(entry)) {
        if (isHidden(inside.name)) {
          leftOut = true;
        } else {
          waiting.push(inside);
        }
      }
    }

    if (files.length > maximumFiles) {
      break;
    }
  }

  return { files: inOrder(files), leftOut };
}

export const droppedFiles = Mount.makeStream("DroppedFiles", {}, (target: HTMLElement) =>
  Stream.callback<readonly FileSystemEntry[]>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = new AbortController();

        target.addEventListener(
          "drop",
          ({ dataTransfer }) => {
            Queue.offerUnsafe(
              queue,
              Array.from(dataTransfer?.items ?? [], (item) => item.webkitGetAsEntry()).filter(
                Predicate.isNotNull,
              ),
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
      Effect.tryPromise({ try: () => filesIn(entries), catch: () => "Unreadable" as const }).pipe(
        Effect.orElseSucceed(() => null),
      ),
    ),
  ),
);
