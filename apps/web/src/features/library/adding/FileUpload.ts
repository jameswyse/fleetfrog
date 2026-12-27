import { Context, Effect, Layer, Schema } from "effect";

import { LibraryUploadError, resumableFileBytes } from "@fleetfrog/protocol/library/libraryItem";

export class UploadInterrupted extends Schema.TaggedError<
  UploadInterrupted,
  { readonly brand: unique symbol }
>()("UploadInterrupted", { cause: Schema.Defect() }) {}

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

const refusal = (request: XMLHttpRequest) =>
  decodeRefusal(request.responseText).pipe(
    Effect.mapError((cause) => new UploadInterrupted({ cause })),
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

const put = (toSend: FileToSend, offset: number) =>
  Effect.callback<"sent" | "restart", FileUnreadable | LibraryUploadError | UploadInterrupted>(
    (resume) => {
      const { address, file, onProgress } = toSend;
      const request = new XMLHttpRequest();
      request.open("PUT", address);

      if (offset > 0) {
        request.setRequestHeader("Upload-Offset", String(offset));
        onProgress(offset);
      }

      request.upload.addEventListener("progress", ({ loaded }) => onProgress(offset + loaded));
      request.addEventListener("load", () => {
        if (offset > 0 && request.status === 412) {
          resume(Effect.succeed("restart"));
        } else {
          resume(request.status === 200 ? Effect.succeed("sent") : refusal(request));
        }
      });
      request.addEventListener("error", () => resume(whyFailed(toSend)));
      request.send(offset > 0 ? file.slice(offset) : file);

      return Effect.sync(() => request.abort());
    },
  );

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
