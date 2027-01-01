import { Effect, Option } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { safeFileHeaders, sendPicture } from "../library/deliverFile.ts";
import { mobileNotFound, readMobile } from "./mobileRead.ts";

import type { ImageMediaType } from "@fleetfrog/protocol/domain/uploadedImage";

interface MobilePicture {
  readonly data: Uint8Array;
  readonly mediaType?: ImageMediaType;
}

export const safeContent = Effect.map(HttpServerResponse.setHeaders(safeFileHeaders));

export function mobilePictureRoute<E, R>(
  directory: `/${string}`,
  find: (icon: string) => Effect.Effect<Option.Option<MobilePicture>, E, R>,
) {
  return HttpRouter.add(
    "GET",
    `${directory}/:icon`,
    readMobile(
      Effect.gen(function* () {
        const { icon = "" } = yield* HttpRouter.params;
        const picture = yield* find(icon);

        return Option.isSome(picture)
          ? yield* sendPicture(picture.value.data, picture.value.mediaType)
          : mobileNotFound;
      }),
    ).pipe(safeContent),
  );
}
