import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { Query } from "effect/ui";

export const shownTextBytes = 512 * 1024;

export class FileUnread extends Schema.TaggedError<FileUnread, { readonly brand: unique symbol }>()(
  "FileUnread",
  { cause: Schema.Defect() },
) {}

export const readShownText = Effect.fnUntraced(
  function* (http: HttpClient.HttpClient, address: string, size: number) {
    if (size === 0) {
      return "";
    }

    const request = HttpClientRequest.get(address).pipe(
      HttpClientRequest.setHeader("range", `bytes=0-${shownTextBytes - 1}`),
    );

    const response = yield* HttpClient.filterStatusOk(http).execute(request);
    const text = yield* response.text;

    return size > shownTextBytes ? text.replace(/\uFFFD$/u, "") : text;
  },
  Effect.timeout("30 seconds"),
  Effect.mapError((cause) => new FileUnread({ cause })),
);

export class ReadText extends Query.Service<ReadText>()("Library/text", {
  args: { address: Schema.String, size: Schema.Int },
  success: Schema.String,
  error: FileUnread,
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (http) =>
        ({ address, size }) =>
          readShownText(http, address, size),
    ),
  );
}
