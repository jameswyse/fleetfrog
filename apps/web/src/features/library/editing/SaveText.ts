import { Context, Effect, Layer, Predicate, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient } from "effect/http";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { runWrite } from "#/rpc/runWrite.ts";
import {
  addressUnder,
  LibraryItem,
  libraryFileAddress,
  LibraryVersionOutOfDate,
  type LibrarySave,
} from "@fleetfrog/protocol/library/libraryItem";

import { FileUpload } from "../adding/FileUpload.ts";
import {
  cancelSave,
  describeRefusal,
  mayPass,
  reconnecting,
  startSave,
  type SaveRefusal,
} from "../adding/startSave.ts";
import { describeFailure } from "../libraryFailure.ts";
import { saverName } from "../libraryLabels.ts";
import { readWholeText, TextNotEditable } from "./readWholeText.ts";

import type { FileUnread } from "../preview/ReadText.ts";

export const TextPlace = Schema.Struct({
  owner: Schema.String,
  item: LibraryItem.fields.item,
  path: Schema.String,
  fileId: Schema.optionalKey(Schema.String),
});
export type TextPlace = typeof TextPlace.Type;

export interface LatestText {
  readonly version: number;
  readonly savedBy: string;
  readonly sha256: string;
  readonly size: number;
  readonly read: Effect.Effect<string, FileUnread | TextNotEditable>;
}

export type TextRefusal = SaveRefusal | FileUnread | TextNotEditable;

const reasons = {
  TooLong: "This file is over 512 KB, so it can’t be edited here.",
  NotText: "This file isn’t UTF-8 text, so it can’t be edited here.",
  Gone: "This file isn’t in the item’s latest version any more.",
  OthersMissing: "Another of this item’s files is missing. Restore it, then try again.",
} satisfies Record<TextNotEditable["reason"], string>;

export function describeTextRefusal(refusal: TextRefusal) {
  if (refusal._tag === "TextNotEditable") {
    return reasons[refusal.reason];
  }

  return refusal._tag === "FileUnread"
    ? describeFailure(refusal, "read this file")
    : refusal._tag === "ConnectionFailed" || refusal._tag === "UploadInterrupted"
      ? "Couldn’t reach your hub to save this. Check your connection and try again."
      : describeRefusal(refusal);
}

const makeSaveText = Effect.gen(function* () {
  const api = yield* OwnerClient;
  const upload = yield* FileUpload;
  const http = yield* HttpClient.HttpClient;
  const scope = yield* Effect.scope;

  const send = Effect.fnUntraced(
    function* (owner: string, input: LibrarySave, { path, file }: { path: string; file: File }) {
      const started = yield* startSave(api, owner, input);

      if (started._tag === "Saved") {
        return started.version;
      }

      if (started.waiting.some((waiting) => waiting !== path)) {
        return yield* new TextNotEditable({ reason: "OthersMissing" });
      }

      yield* upload
        .send({
          address: addressUnder(started.address, path),
          path,
          file,
          onProgress: () => undefined,
        })
        .pipe(Effect.catchTag("LibraryUploadClosed", () => Effect.void));

      const finished = yield* startSave(api, owner, input);

      return finished._tag === "Saved"
        ? finished.version
        : yield* new TextNotEditable({ reason: "OthersMissing" });
    },
    Effect.retry({ schedule: reconnecting, while: mayPass }),
    (sent, owner, { save }) => Effect.tapError(sent, () => cancelSave(api, owner, save)),
  );

  const saveOnce = Effect.fnUntraced(function* <E>(
    { owner, item, path, fileId }: TextPlace,
    change: (latest: LatestText) => Effect.Effect<string | null, E>,
  ) {
    const readItem = api
      .request(owner, (client) => client("LibraryItem", { item }))
      .pipe(Effect.retry({ schedule: reconnecting, while: mayPass }));

    const { shown, versions } = yield* readItem;
    const { version, kind } = versions[0];
    const current = shown.files.find((file) => file.path === path);

    if (!current || (fileId && current.id !== fileId)) {
      return yield* new TextNotEditable({ reason: "Gone" });
    }

    const text = yield* change({
      version,
      savedBy: saverName(versions[0]),
      sha256: current.sha256,
      size: current.size,
      read: readWholeText(http, libraryFileAddress(item, version, path), current.size).pipe(
        Effect.retry({ schedule: reconnecting, while: Predicate.isTagged("FileUnread") }),
      ),
    });

    if (text === null) {
      const latest = (yield* readItem).versions[0].version;

      return latest === version ? version : yield* new LibraryVersionOutOfDate({ latest });
    }

    const file = new File([text], path.split("/").at(-1) ?? path);

    const declare = (saved: (typeof shown.files)[number]) =>
      saved === current
        ? { path, size: file.size }
        : { path: saved.path, size: saved.size, sha256: saved.sha256 };

    const [first, ...others] = shown.files;

    return yield* send(
      owner,
      {
        save: SecureRandom.uuidV4Unsafe(),
        to: { _tag: "Version", item, expectedVersion: version, keepName: true },
        ...(kind !== "document" && { kind }),
        files: [declare(first), ...others.map(declare)],
      },
      { path, file },
    );
  });

  return {
    save: Effect.fn("SaveText.save")(
      <E = never>(
        place: TextPlace,
        change: (latest: LatestText) => Effect.Effect<string | null, E>,
        {
          keptDraft = false,
          whenSaved = Effect.void,
        }: { readonly keptDraft?: boolean; readonly whenSaved?: Effect.Effect<void> } = {},
      ) =>
        runWrite(
          scope,
          saveOnce(place, change).pipe(
            Effect.retry({ times: 5, while: Predicate.isTagged("LibraryVersionOutOfDate") }),
            Effect.tap(whenSaved),
          ),
          () => ({
            _tag: "Refused",
            reason: keptDraft ? "Your text is kept as a draft in this browser." : null,
          }),
          { task: "save your text" },
        ),
    ),
  };
});

export class SaveText extends Context.Service<SaveText, Effect.Success<typeof makeSaveText>>()(
  "web/SaveText",
) {
  static readonly layer = Layer.effect(this, makeSaveText);
}
