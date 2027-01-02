import { Effect, Predicate, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import {
  ItemName,
  PublishSkills,
  RestoreSkills,
  SkillFile,
  SkillFilePath,
  SkillVersion,
  type SkillSet,
} from "@fleetfrog/protocol/skills/skillSet";

import { ReadMachineSkills, ReadSkillSet } from "./readSkillSet.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";

export const Seen = Schema.NullOr(SkillFile.fields.checksum);

export const SkillEdit = UiSchema.TaggedEnum({
  Write: {
    path: SkillFilePath,
    contents: Schema.Uint8Array,
    base: Seen,
    executable: Schema.optionalKey(Schema.Boolean),
  },
  RemoveFile: { path: SkillFilePath, seen: Seen },
  Remove: { seen: Seen },
  Discard: { seen: Seen },
});
export type SkillEdit = typeof SkillEdit.Type;

export const EditOutcome = UiSchema.TaggedEnum({
  Saved: {},
  Overtaken: {},
  Failed: { message: Schema.String },
});
export type EditOutcome = typeof EditOutcome.Type;

export const PublishOutcome = UiSchema.TaggedEnum({
  Published: { version: SkillVersion },
  Failed: { message: Schema.String },
});

export const describeFailure = (error: ClientError | { readonly _tag: "TimeoutError" }) =>
  error._tag === "Denied"
    ? "You don’t have access to this. Sign in again."
    : "Couldn’t confirm this with your hub. Check whether it worked before you try again.";

const itemIn = ({ published, draft }: SkillSet, name: ItemName) => {
  const change = draft.find((each) => each.name === name);

  return (change ? change.item : published?.items.find((item) => item.name === name)) ?? null;
};

const sendEdit = (client: Client, name: ItemName, edit: SkillEdit) =>
  SkillEdit.match(edit, {
    Write: ({ path, contents, base, executable }) =>
      Effect.gen(function* () {
        const item = itemIn(yield* client("ReadSkills", {}), name);
        const file = item?.files.find((each) => each.path === path);

        if ((file?.checksum ?? null) !== base) {
          return EditOutcome.Overtaken();
        }

        yield* client("EditSkillsDraft", {
          name,
          checksum: item?.checksum ?? null,
          edit: {
            _tag: "ChangeFiles",
            write: [{ path, contents, ...(executable !== undefined && { executable }) }],
            remove: [],
          },
        });

        return EditOutcome.Saved();
      }).pipe(Effect.retry({ times: 3, while: Predicate.isTagged("ActionChanged") })),
    RemoveFile: ({ path, seen }) =>
      client("EditSkillsDraft", {
        name,
        checksum: seen,
        edit: { _tag: "ChangeFiles", write: [], remove: [path] },
      }).pipe(Effect.as(EditOutcome.Saved())),
    Remove: ({ seen }) =>
      client("EditSkillsDraft", { name, checksum: seen, edit: { _tag: "RemoveItem" } }).pipe(
        Effect.as(EditOutcome.Saved()),
      ),
    Discard: ({ seen }) =>
      client("EditSkillsDraft", { name, checksum: seen, edit: { _tag: "DiscardChange" } }).pipe(
        Effect.as(EditOutcome.Saved()),
      ),
  });

export class EditSkill extends Command.Service<EditSkill>()("Skills/edit", {
  args: { owner: Schema.String, name: ItemName, edit: SkillEdit },
  success: EditOutcome,
  invalidates: ({ owner }) => [ReadSkillSet.entry({ owner })],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, name, edit }) =>
          api
            .write(
              owner,
              (connection) =>
                connection.request((client) =>
                  sendEdit(client, name, edit).pipe(
                    Effect.catchTags({
                      InvalidAction: ({ reason }) =>
                        Effect.succeed(EditOutcome.Failed({ message: reason })),
                      ActionChanged: () => Effect.succeed(EditOutcome.Overtaken()),
                    }),
                  ),
                ),
              { task: "change the skills draft" },
            )
            .pipe(
              Effect.catch((error) =>
                Effect.succeed(EditOutcome.Failed({ message: describeFailure(error) })),
              ),
            ),
    ),
  );
}

export class PublishVersion extends Command.Service<PublishVersion>()("Skills/publish", {
  args: { owner: Schema.String, request: Schema.Union([PublishSkills, RestoreSkills]) },
  success: PublishOutcome,
  invalidates: ({ owner }) => [ReadSkillSet.entry({ owner }), ReadMachineSkills.entry({ owner })],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, request }) =>
          api
            .write(
              owner,
              (connection) =>
                connection.request((client) =>
                  ("version" in request
                    ? client("RestoreSkills", request)
                    : client("PublishSkills", request)
                  ).pipe(
                    Effect.map((version) => PublishOutcome.Published({ version })),
                    Effect.catchTags({
                      InvalidAction: ({ reason }) =>
                        Effect.succeed(PublishOutcome.Failed({ message: reason })),
                      ActionChanged: () =>
                        Effect.succeed(
                          PublishOutcome.Failed({
                            message:
                              "The draft or the published version changed, so nothing was published. Check the changes, then publish again.",
                          }),
                        ),
                    }),
                  ),
                ),
              { task: "publish your skills" },
            )
            .pipe(
              Effect.catch((error) =>
                Effect.succeed(PublishOutcome.Failed({ message: describeFailure(error) })),
              ),
            ),
    ),
  );
}
