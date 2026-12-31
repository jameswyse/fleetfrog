import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { Context, Effect, Layer, Schema } from "effect";

import { LibraryUploadError } from "@fleetfrog/protocol/library/libraryChanges";
import { resumableFileBytes } from "@fleetfrog/protocol/library/libraryItem";

export class UploadInterrupted extends Schema.TaggedError<
  UploadInterrupted,
  { readonly brand: unique symbol }
>()("UploadInterrupted", { cause: Schema.Defect() }) {}

export class UploadRefused extends Schema.TaggedError<
  UploadRefused,
  { readonly brand: unique symbol }
>()("UploadRefused", { path: Schema.String, status: Schema.Int, cause: Schema.Defect() }) {}

export class FileUnreadable extends Schema.TaggedError<
  FileUnreadable,
  { readonly brand: unique symbol }
>()("FileUnreadable", { path: Schema.String }) {}

const whyFailed = ({ path, file }: FileToSend) =>
  Effect.tryPromise({
    try: () => file.stream().getReader().read(),
    catch: () => new FileUnreadable({ path }),
  }).pipe(
    Effect.andThen(Effect.fail(new UploadInterrupted({ cause: "The connection was lost." }))),
  );

const decodeRefusal = Schema.decodeUnknownEffect(Schema.fromJsonString(LibraryUploadError));

export const uploadRefusal = (
  { status, responseText }: Pick<XMLHttpRequest, "status" | "responseText">,
  path: string,
) =>
  decodeRefusal(responseText).pipe(
    Effect.mapError((cause) =>
      status >= 400 && status < 500 && status !== 408 && status !== 429
        ? new UploadRefused({ path, status, cause })
        : new UploadInterrupted({ cause }),
    ),
    Effect.flatMap(Effect.fail),
  );

export interface FileToSend {
  readonly address: string;
  readonly path: string;
  readonly file: File;
  readonly onProgress: (sentBytes: number) => void;
}

const startingOffset = ({ address, file }: FileToSend) =>
  Effect.tryPromise({
    try: async (signal) => {
      const reply = await fetch(address, { method: "HEAD", signal, redirect: "error" });
      const raw = reply.headers.get("upload-offset");
      const offset = Number(raw);

      return reply.ok &&
        raw &&
        /^\d+$/u.test(raw) &&
        Number.isSafeInteger(offset) &&
        offset < file.size
        ? offset
        : 0;
    },
    catch: (cause) => new UploadInterrupted({ cause }),
  });

const prefixChecksum = Effect.fnUntraced(function* (
  { file, path }: Pick<FileToSend, "file" | "path">,
  offset: number,
) {
  const hash = sha256.create();
  const chunkSize = 1024 * 1024;

  for (let start = 0; start < offset; start += chunkSize) {
    const chunk = yield* Effect.tryPromise({
      try: () => file.slice(start, Math.min(start + chunkSize, offset)).arrayBuffer(),
      catch: () => new FileUnreadable({ path }),
    });

    hash.update(new Uint8Array(chunk));
  }

  return bytesToHex(hash.digest());
});

export const uploadPart = Effect.fnUntraced(function* (
  source: Pick<FileToSend, "file" | "path">,
  offset: number,
) {
  const { file } = source;
  const headers = new Headers();

  if (offset > 0) {
    headers.set("Upload-Offset", String(offset));
    headers.set("Upload-Prefix-SHA256", yield* prefixChecksum(source, offset));
  }

  return { headers, body: offset > 0 ? file.slice(offset) : file };
});

const put = Effect.fnUntraced(function* (toSend: FileToSend, offset: number) {
  if (offset > 0) {
    toSend.onProgress(offset);
  }

  const { headers, body } = yield* uploadPart(toSend, offset);

  return yield* Effect.callback<
    "sent" | "restart",
    FileUnreadable | LibraryUploadError | UploadInterrupted | UploadRefused
  >((resume) => {
    const { address, onProgress } = toSend;
    const request = new XMLHttpRequest();
    request.open("PUT", address);

    headers.forEach((value, key) => request.setRequestHeader(key, value));

    request.upload.addEventListener("progress", ({ loaded }) => onProgress(offset + loaded));
    request.addEventListener("load", () => {
      if (offset > 0 && request.status === 412) {
        resume(Effect.succeed("restart"));
      } else {
        resume(
          request.status === 200 ? Effect.succeed("sent") : uploadRefusal(request, toSend.path),
        );
      }
    });
    request.addEventListener("error", () => resume(whyFailed(toSend)));
    request.send(body);

    return Effect.sync(() => request.abort());
  });
});

const send = Effect.fn("FileUpload.send")(function* (toSend: FileToSend) {
  const offset = toSend.file.size >= resumableFileBytes ? yield* startingOffset(toSend) : 0;

  if ((yield* put(toSend, offset)) === "restart") {
    toSend.onProgress(0);
    yield* put(toSend, 0);
  }
});

export class FileUpload extends Context.Service<FileUpload, { readonly send: typeof send }>()(
  "web/FileUpload",
) {
  static readonly layer = Layer.succeed(this, { send });
}
