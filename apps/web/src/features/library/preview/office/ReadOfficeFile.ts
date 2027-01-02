import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import { FileUnread } from "../ReadText.ts";
import { OfficeFile, OfficeFormat, type OfficeRequest } from "./officeFile.ts";
import { largestOfficeFile, longestDownload, longestReading } from "./officeLimits.ts";

const tooLarge: OfficeFile = { _tag: "TooLarge" };
const unreadable: OfficeFile = { _tag: "Unreadable" };

const startWorker = Effect.acquireRelease(
  Effect.try({
    try: () => new Worker(new URL("./officeWorker.ts", import.meta.url), { type: "module" }),
    catch: () => unreadable,
  }),
  (worker) => Effect.sync(() => worker.terminate()),
);

const readInWorker = (bytes: ArrayBuffer, format: OfficeFormat) =>
  startWorker.pipe(
    Effect.flatMap((worker) =>
      Effect.callback<unknown, OfficeFile>((resume) => {
        worker.addEventListener("message", ({ data }) => resume(Effect.succeed(data)));

        worker.addEventListener("error", (cause) => {
          cause.preventDefault();
          resume(Effect.fail(unreadable));
        });

        worker.postMessage({ bytes, format } satisfies OfficeRequest, [bytes]);
      }),
    ),
    Effect.flatMap(Schema.decodeUnknownEffect(OfficeFile)),
    Effect.timeout(longestReading),
    Effect.scoped,
    Effect.orElseSucceed(() => unreadable),
  );

export class ReadOfficeFile extends Query.Service<ReadOfficeFile>()("Library/officeFile", {
  args: { address: Schema.String, size: Schema.Int, format: OfficeFormat },
  success: OfficeFile,
  error: FileUnread,
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (http) =>
        ({ address, size, format }) =>
          size > largestOfficeFile
            ? Effect.succeed(tooLarge)
            : HttpClient.filterStatusOk(http)
                .get(address)
                .pipe(
                  Effect.flatMap((response) => response.arrayBuffer),
                  Effect.timeout(longestDownload),
                  Effect.mapError((cause) => new FileUnread({ cause })),
                  Effect.flatMap((bytes) =>
                    bytes.byteLength > largestOfficeFile
                      ? Effect.succeed(tooLarge)
                      : readInWorker(bytes, format),
                  ),
                ),
    ),
  );
}
