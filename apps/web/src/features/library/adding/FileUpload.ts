import { Context, Effect, Layer, Schema } from "effect";

import { LibraryUploadError } from "@fleetfrog/protocol/library/libraryItem";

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

const send = (toSend: FileToSend) =>
  Effect.callback<void, FileUnreadable | LibraryUploadError | UploadInterrupted>((resume) => {
    const { address, file, onProgress } = toSend;
    const request = new XMLHttpRequest();
    request.open("PUT", address);
    request.upload.addEventListener("progress", ({ loaded }) => onProgress(loaded));
    request.addEventListener("load", () => {
      resume(request.status === 200 ? Effect.void : refusal(request));
    });
    request.addEventListener("error", () => resume(whyFailed(toSend)));
    request.send(file);

    return Effect.sync(() => request.abort());
  });

export class FileUpload extends Context.Service<FileUpload, { readonly send: typeof send }>()(
  "web/FileUpload",
) {
  static readonly layer = Layer.succeed(this, { send: Effect.fn("FileUpload.send")(send) });
}
