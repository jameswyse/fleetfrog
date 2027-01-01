import { Effect, Queue, Schema, Semaphore, Stream } from "effect";
import { Mount } from "effect/ui";

import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";

import { phoneWidth } from "../overview/phoneDetails.ts";
import { modelFormat } from "./preview/previewKind.ts";

import type { LibraryFile } from "@fleetfrog/protocol/library/libraryFiles";

export const largestListModel = 25_000_000;

export const ListFormat = Schema.Literals(["stl", "3mf", "obj", "glb"]);

const SavingData = Schema.Struct({
  connection: Schema.Struct({ saveData: Schema.Literal(true) }),
});

const oneAtATime = Semaphore.makeUnsafe(1);
const tried = new Set<string>();
const unfinished = (address: string) => `library-picture-unfinished:${address}`;

export function listFormat({ mediaType, size }: Pick<LibraryFile, "mediaType" | "size">) {
  const format = ListFormat.literals.find((known) => known === modelFormat(mediaType));

  return size <= largestListModel ? format : undefined;
}

const drawsHere = () => !matchMedia(phoneWidth).matches && !Schema.is(SavingData)(navigator);

const untilSeen = (row: Element) =>
  Effect.callback<void>((resume) => {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) {
        resume(Effect.void);
      }
    });

    observer.observe(row);

    return Effect.sync(() => observer.disconnect());
  });

const untilTabShows = Effect.callback<void>((resume) => {
  const check = () => {
    if (document.visibilityState === "visible") {
      resume(Effect.void);
    }
  };

  document.addEventListener("visibilitychange", check);
  check();

  return Effect.sync(() => document.removeEventListener("visibilitychange", check));
});

export const Pictured = { Pictured: { image: UploadedImage } };

export const drawListPicture = Mount.makeStream(
  "Library/drawListPicture",
  { args: { address: Schema.String, format: ListFormat } },
  (icon: Element, { address, format }) =>
    Stream.callback<{ readonly _tag: "Pictured"; readonly image: UploadedImage }>(
      Effect.fnUntraced(function* (queue) {
        if (
          tried.has(address) ||
          localStorage.getItem(unfinished(address)) !== null ||
          !drawsHere()
        ) {
          return;
        }

        yield* untilSeen(icon.parentElement ?? icon);

        const image = yield* oneAtATime
          .withPermit(
            Effect.andThen(
              untilTabShows,
              Effect.tryPromise({
                try: async (signal) => {
                  if (tried.has(address)) {
                    return null;
                  }

                  const response = await fetch(address, { signal });

                  if (!response.ok) {
                    throw new Error("The file didn't load.");
                  }

                  const bytes = await response.arrayBuffer();
                  tried.add(address);
                  localStorage.setItem(unfinished(address), "");

                  try {
                    const { pictureOf } = await import("./preview/model/pictureOf.ts");

                    return await pictureOf(bytes, format);
                  } finally {
                    localStorage.removeItem(unfinished(address));
                  }
                },
                catch: () => null,
              }),
            ),
          )
          .pipe(Effect.match({ onSuccess: (taken) => taken, onFailure: (none) => none }));

        if (image !== null) {
          Queue.offerUnsafe(queue, { _tag: "Pictured", image });
        }
      }),
    ),
);
