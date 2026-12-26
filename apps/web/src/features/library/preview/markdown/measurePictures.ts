import { Effect, Schema } from "effect";

import type { PreviewFile } from "../previewFile.ts";

export const PictureSize = Schema.Struct({
  width: Schema.Finite,
  height: Schema.Finite,
  scalable: Schema.Boolean,
});
export type PictureSize = typeof PictureSize.Type;

type Picture = Pick<PreviewFile, "address" | "mediaType">;

const loadPicture = (address: string) =>
  Effect.callback<{ readonly width: number; readonly height: number } | null>((resume) => {
    const picture = new Image();

    picture.addEventListener("load", () => {
      const { naturalWidth: width, naturalHeight: height } = picture;

      resume(Effect.succeed(width > 0 && height > 0 ? { width, height } : null));
    });
    picture.addEventListener("error", () => resume(Effect.succeed(null)));
    picture.src = address;

    return Effect.sync(() => {
      picture.src = "";
    });
  }).pipe(Effect.timeoutOrElse({ duration: "1 second", orElse: () => Effect.succeed(null) }));

const statesItsSize = Effect.fnUntraced(
  function* (address: string) {
    const text = yield* Effect.promise(async (signal) => {
      const response = await fetch(address, { signal });

      if (!response.ok) {
        throw new Error(`The picture answered ${response.status}`);
      }

      return response.text();
    });

    const { documentElement } = new DOMParser().parseFromString(text, "image/svg+xml");

    return ["width", "height"].some((side) =>
      /^\s*[\d.]+\s*[a-z]*\s*$/iu.test(documentElement.getAttribute(side) ?? ""),
    );
  },
  Effect.timeoutOrElse({ duration: "500 millis", orElse: () => Effect.succeed(true) }),
  Effect.catchDefect(() => Effect.succeed(true)),
);

const measurePicture = Effect.fnUntraced(
  function* ({ address, mediaType }: Picture) {
    const size = yield* loadPicture(address);

    return (
      size && {
        ...size,
        scalable: mediaType === "image/svg+xml" && !(yield* statesItsSize(address)),
      }
    );
  },
  Effect.catchDefect(() => Effect.succeed(null)),
);

export const measurePictures = (pictures: Iterable<Picture>) =>
  Effect.forEach(
    pictures,
    (picture) => Effect.map(measurePicture(picture), (size) => [picture.address, size] as const),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map((measured) =>
      Object.fromEntries(measured.flatMap(([address, size]) => (size ? [[address, size]] : []))),
    ),
  );
