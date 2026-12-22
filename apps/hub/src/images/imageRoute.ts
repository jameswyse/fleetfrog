import { Effect, Option } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { httpStorage } from "../persistence/storageFailure.ts";

import type { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";

import type { StorageError } from "../persistence/storageFailure.ts";

export function imageRoute<R>(
  directory: `/${string}`,
  find: (id: string) => Effect.Effect<Option.Option<UploadedImage>, StorageError, R>,
) {
  return HttpRouter.add(
    "GET",
    `${directory}/:id`,
    Effect.gen(function* () {
      const { id } = yield* HttpRouter.params;
      const image = id === undefined ? Option.none() : yield* find(id);

      return Option.match(image, {
        onNone: () => HttpServerResponse.text("No such picture.", { status: 404 }),
        onSome: ({ mediaType, data }) =>
          HttpServerResponse.uint8Array(data, {
            contentType: mediaType,
            headers: {
              "cache-control": "public, max-age=31536000, immutable",
              "content-security-policy": "default-src 'none'; sandbox",
              "x-content-type-options": "nosniff",
            },
          }),
      });
    }).pipe(httpStorage),
  );
}
