import { Console, Effect, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { invalid, invalidArguments, Unavailable } from "@fleetfrog/client-tools/clientFailure";
import {
  describeFolders,
  describeSimilar,
  libraryLink,
  SaveInput,
  saveReceipt,
  startSave,
} from "@fleetfrog/client-tools/libraryOperations";
import { LibraryKind, maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";
import { LibrarySave } from "@fleetfrog/protocol/library/libraryItem";

import { hubConnection } from "./hubConnection.ts";
import { transfersAtOnce, uploadFile } from "./libraryTransfers.ts";
import { describeContents, findFiles } from "./localFiles.ts";

const decodeInput = Schema.decodeUnknownEffect(SaveInput);

const optionalText = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDefault(undefined), Flag.withDescription(description));

export const librarySave = Command.make(
  "library-save",
  {
    paths: Argument.String("path").pipe(
      Argument.withDescription("A file, or a folder to save everything in."),
      Argument.atLeast(1),
    ),
    title: optionalText("title", "Required for a new item. Renames an existing one."),
    project: optionalText("project", "The project ID a new item belongs to."),
    folder: optionalText("folder", "The folder in that project. Use one it has when it fits."),
    item: optionalText("item", "Add a version to this item."),
    expectedVersion: Flag.Int("expected-version").pipe(
      Flag.withDefault(undefined),
      Flag.withDescription("Required with --item. The version you started from."),
    ),
    kind: Flag.Literals("kind", LibraryKind.literals).pipe(
      Flag.withDefault(undefined),
      Flag.withDescription("Worked out from the files if omitted."),
    ),
    save: Flag.String("save").pipe(
      Flag.withSchema(LibrarySave.fields.save),
      Flag.withDefault(Effect.sync(() => crypto.randomUUID())),
      Flag.withDescription("Generated if omitted. Reuse on retry."),
    ),
  },
  Effect.fnUntraced(function* ({ paths, ...details }) {
    yield* Console.error(JSON.stringify({ save: details.save }));
    const { files, leftOut } = yield* findFiles(paths);

    if (files.length > maximumFiles) {
      return yield* invalid([
        { argument: null, message: `Save up to ${maximumFiles} files at a time` },
      ]);
    }

    const described = yield* Effect.forEach(
      files,
      ({ path, source }) =>
        describeContents(source).pipe(Effect.map((contents) => ({ path, ...contents }))),
      { concurrency: transfersAtOnce },
    );

    const input = yield* decodeInput({
      ...Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined)),
      files: described,
    }).pipe(Effect.mapError(invalidArguments));

    const { client, origin } = yield* hubConnection;
    const started = yield* startSave(client, input);
    const receipt = saveReceipt(started);
    yield* Console.error(JSON.stringify(receipt));

    if (started._tag === "Uploading") {
      const waiting = new Set(started.waiting);

      yield* Effect.forEach(
        files.filter(({ path }) => waiting.has(path)),
        (file) => uploadFile(origin + started.address, file),
        { concurrency: transfersAtOnce, discard: true },
      ).pipe(Effect.catchTag("LibraryUploadClosed", () => Effect.void));
    }

    const saved = started._tag === "Saved" ? started : yield* startSave(client, input);

    if (saved._tag !== "Saved") {
      return yield* new Unavailable();
    }

    const { item, version } = saved;
    const link = libraryLink(origin, item, version);

    return yield* Console.log(
      JSON.stringify(
        {
          receipt,
          version,
          link,
          ...(leftOut.length > 0 && { leftOut }),
          ...describeSimilar(origin, started, saved._tag),
          ...describeFolders(started),
        },
        null,
        2,
      ),
    );
  }, Effect.scoped),
).pipe(
  Command.withDescription(
    `Save files to the Library, so people and other agents can open them from anywhere, even after this folder is gone. Save finished work worth keeping, such as a report, drawing, photo, recording, printable part or small website. Don't save source code that belongs in a repository, or anything containing secrets. Give --title for a new item, or --item with --expected-version to add a version. A newer version by someone else is refused, never replaced. Pass files, or a folder to keep its structure, up to ${maximumFiles} files. Hidden files and links inside a folder are left out and listed in leftOut. The version appears once every file has arrived.`,
  ),
);
