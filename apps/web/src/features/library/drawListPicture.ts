import { Effect, Fiber, Queue, Schema, Semaphore, Stream } from "effect";
import { Mount } from "effect/ui";

import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";

import { phoneWidth } from "../overview/phoneDetails.ts";
import { ListFormat, type ListPictureRequest } from "./preview/model/listPictureRequest.ts";
import { modelFormat } from "./preview/previewKind.ts";

import type { LibraryFile } from "@fleetfrog/protocol/library/libraryFiles";

export const largestListModel = 25_000_000;

type ListFormat = typeof ListFormat.Type;

const SavingData = Schema.Struct({
  connection: Schema.Struct({ saveData: Schema.Literal(true) }),
});

const oneAtATime = Semaphore.makeUnsafe(1);
const drawings = new Map<string, Fiber.Fiber<UploadedImage | null>>();
const longestDownload = "1 minute";
const longestDrawing = "15 seconds";
const unfinished = (address: string) => `fleetfrog.libraryPicture.unfinished:${address}`;

const whenStorageAllows = <A>(use: () => A, otherwise: A) =>
  Effect.try({ try: use, catch: () => otherwise }).pipe(
    Effect.match({ onSuccess: (used) => used, onFailure: (blocked) => blocked }),
  );

const isUnfinished = (address: string) =>
  whenStorageAllows(() => localStorage.getItem(unfinished(address)) !== null, false);

export function listFormat({ mediaType, size }: Pick<LibraryFile, "mediaType" | "size">) {
  const format = ListFormat.literals.find((known) => known === modelFormat(mediaType));

  return size <= largestListModel ? format : undefined;
}

function drawsOffScreen() {
  if (typeof OffscreenCanvas === "undefined") {
    return false;
  }

  const context = new OffscreenCanvas(1, 1).getContext("webgl2");
  context?.getExtension("WEBGL_lose_context")?.loseContext();

  return context !== null;
}

const offScreen = { known: null as boolean | null };

const drawsHere = () =>
  !matchMedia(phoneWidth).matches &&
  !Schema.is(SavingData)(navigator) &&
  (offScreen.known ??= drawsOffScreen());

const untilSeen = (row: Element) =>
  Effect.callback<void>((resume) => {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) {
        observer.disconnect();
        resume(Effect.void);
      }
    });

    observer.observe(row);

    return Effect.sync(() => observer.disconnect());
  });

const untilTabShows = Effect.callback<void>((resume) => {
  const waiting = new AbortController();

  const check = () => {
    if (document.visibilityState === "visible") {
      waiting.abort();
      resume(Effect.void);
    }
  };

  document.addEventListener("visibilitychange", check, { signal: waiting.signal });
  check();

  return Effect.sync(() => waiting.abort());
});

const drawInWorker = (bytes: ArrayBuffer, format: ListFormat) =>
  Effect.acquireUseRelease(
    Effect.try({
      try: () =>
        new Worker(new URL("./preview/model/listPictureWorker.ts", import.meta.url), {
          type: "module",
        }),
      catch: () => null,
    }),
    (worker) =>
      Effect.callback<unknown, ErrorEvent>((resume) => {
        worker.addEventListener("message", ({ data }) => resume(Effect.succeed(data)));

        worker.addEventListener("error", (cause) => {
          cause.preventDefault();
          resume(Effect.fail(cause));
        });

        worker.postMessage({ bytes, format } satisfies typeof ListPictureRequest.Type, [bytes]);
      }).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.NullOr(UploadedImage))),
        Effect.timeout(longestDrawing),
      ),
    (worker) => Effect.sync(() => worker.terminate()),
  );

const draw = (address: string, format: ListFormat) =>
  oneAtATime
    .withPermit(
      Effect.gen(function* () {
        yield* untilTabShows;

        const bytes = yield* Effect.tryPromise({
          try: async (signal) => {
            const response = await fetch(address, { signal });

            if (!response.ok) {
              throw new Error("The file didn't load.");
            }

            return response.arrayBuffer();
          },
          catch: () => null,
        }).pipe(
          Effect.timeout(longestDownload),
          Effect.mapError(() => null),
        );

        yield* whenStorageAllows(() => localStorage.setItem(unfinished(address), ""), undefined);
        const image = yield* drawInWorker(bytes, format).pipe(Effect.mapError(() => null));

        if (image !== null) {
          yield* whenStorageAllows(() => localStorage.removeItem(unfinished(address)), undefined);
        }

        return image;
      }),
    )
    .pipe(Effect.match({ onSuccess: (image) => image, onFailure: (none) => none }));

export const Pictured = { Pictured: { image: UploadedImage } };

export const drawListPicture = Mount.makeStream(
  "Library/drawListPicture",
  { args: { address: Schema.String, format: ListFormat } },
  (icon: Element, { address, format }) =>
    Stream.callback<{ readonly _tag: "Pictured"; readonly image: UploadedImage }>(
      Effect.fnUntraced(function* (queue) {
        if (!drawsHere()) {
          return;
        }

        if (!drawings.has(address)) {
          if (yield* isUnfinished(address)) {
            return;
          }

          yield* untilSeen(icon.parentElement ?? icon);
        }

        const drawing = drawings.get(address) ?? (yield* Effect.forkDetach(draw(address, format)));
        drawings.set(address, drawing);
        const image = yield* Fiber.join(drawing);

        if (image !== null) {
          drawings.delete(address);
          Queue.offerUnsafe(queue, { _tag: "Pictured", image });
        }
      }),
    ),
);
