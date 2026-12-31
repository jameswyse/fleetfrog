import { Effect, Struct } from "effect";

import { addressUnder, type LibraryRead } from "@fleetfrog/protocol/library/libraryItem";

import { requestResult } from "./operation.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";

export const readContent = Effect.fnUntraced(function* (
  client: Client,
  origin: string,
  input: LibraryRead["File"],
  explicitPath: boolean,
) {
  const read = client("ReadLibraryFile", input).pipe(requestResult);

  const content = yield* explicitPath
    ? read
    : read.pipe(
        Effect.catchTag(["LibraryFileMissing", "LibraryUnavailable"], (error) =>
          Effect.succeed({ _tag: "Unread" as const, reason: error._tag }),
        ),
      );

  if (content === null) {
    const { address, expiresAt } = yield* client(
      "DownloadFromLibrary",
      Struct.pick(input, ["item", "version"]),
    ).pipe(requestResult);

    return {
      fields: { content, address: addressUnder(origin + address, input.path), expiresAt },
      image: null,
    };
  }

  if (content._tag === "Unread") {
    return { fields: { content: null, reason: content.reason }, image: null };
  }

  if (content._tag === "Image") {
    const { mediaType, data } = content;

    return { fields: { content: { image: mediaType } }, image: { mediaType, data } };
  }

  return { fields: { content: Struct.pick(content, ["text", "next"]) }, image: null };
});
