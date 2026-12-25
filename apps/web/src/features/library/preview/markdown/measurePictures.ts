import { Effect, Schema } from "effect";

export const PictureSize = Schema.Struct({ width: Schema.Finite, height: Schema.Finite });
export type PictureSize = typeof PictureSize.Type;

const measurePicture = (address: string) =>
  Effect.callback<PictureSize | null>((resume) => {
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
  }).pipe(
    Effect.timeoutOrElse({ duration: "1 second", orElse: () => Effect.succeed(null) }),
    Effect.catchDefect(() => Effect.succeed(null)),
  );

export const measurePictures = (addresses: Iterable<string>) =>
  Effect.forEach(
    addresses,
    (address) => Effect.map(measurePicture(address), (size) => [address, size] as const),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map((measured) =>
      Object.fromEntries(measured.flatMap(([address, size]) => (size ? [[address, size]] : []))),
    ),
  );
