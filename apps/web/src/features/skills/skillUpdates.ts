import { Effect, Predicate, Schema } from "effect";
import { Command, Component, Query, UiSchema } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { GitCommit } from "@fleetfrog/protocol/skills/skillImport";
import {
  ItemName,
  largestTextFile,
  SkillFile,
  SkillFilePath,
  SkillItem,
} from "@fleetfrog/protocol/skills/skillSet";
import { planUpdate, type UpdateConflict } from "@fleetfrog/protocol/skills/skillUpdate";

import { Choice, combine, Parts } from "../library/editing/draftMerge.ts";
import { joinText, readForm } from "../library/editing/textForm.ts";
import { describeFailure } from "./changeSkills.ts";
import { readSkillText } from "./readSkillFile.ts";
import { ReadSkillSet, ReadSkillSources } from "./readSkillSet.ts";

export const Side = Schema.Literals(["mine", "theirs"]);
export type Side = typeof Side.Type;

export const ConflictReview = Schema.Struct({
  path: SkillFilePath,
  base: Schema.NullOr(SkillFile),
  mine: Schema.NullOr(SkillFile),
  theirs: Schema.NullOr(SkillFile),
  executable: Schema.NullOr(Schema.Boolean),
  parts: Schema.NullOr(Parts),
});
export type ConflictReview = typeof ConflictReview.Type;

export const UpdateReview = Schema.Struct({
  current: SkillItem,
  base: SkillItem,
  update: SkillItem,
  conflicts: Schema.Array(ConflictReview),
});
export type UpdateReview = typeof UpdateReview.Type;

export const Kept = Schema.Struct({
  lines: Schema.Record(Schema.String, Schema.Array(Schema.NullOr(Choice))),
  files: Schema.Record(Schema.String, Side),
});
export type Kept = typeof Kept.Type;

const Resolved = Schema.Union([
  Schema.Struct({ path: SkillFilePath, take: Side }),
  Schema.Struct({ path: SkillFilePath, text: Schema.String }),
]);
type Resolved = typeof Resolved.Type;

export const own = <A>(record: Readonly<Record<string, A>>, key: string): A | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

export const differencesIn = ({ parts }: ConflictReview) =>
  (parts ?? []).flatMap((part, index) => (Predicate.isString(part) ? [] : [{ ...part, index }]));

export function resolve(conflict: ConflictReview, kept: Kept): Resolved | null {
  const { path, parts } = conflict;

  if (parts === null) {
    const take = own(kept.files, path);

    return take ? { path, take } : null;
  }

  const text: string[] = [];

  for (const [index, part] of parts.entries()) {
    const choice = own(kept.lines, path)?.[index];

    if (Predicate.isString(part)) {
      text.push(part);
    } else if (choice) {
      text.push(part[choice]);
    } else {
      return null;
    }
  }

  return { path, text: joinText(text) };
}

function formOf(text: string) {
  const { marked, newline } = readForm(text).form;

  return /[\r\n]/u.test(text.replaceAll(newline, "")) ? null : `${marked}:${newline}`;
}

const mergedLines = Effect.fnUntraced(function* (
  owner: string,
  { base, mine: kept, theirs, executable }: UpdateConflict,
) {
  if (
    !base ||
    !kept ||
    !theirs ||
    executable === null ||
    [base, kept, theirs].some(({ size }) => size > largestTextFile)
  ) {
    return null;
  }

  const [original, mine, incoming] = yield* Effect.all(
    [readSkillText(owner, base), readSkillText(owner, kept), readSkillText(owner, theirs)],
    { concurrency: 3 },
  );

  if (original === null || mine === null || incoming === null) {
    return null;
  }

  const forms = new Set([original, mine, incoming].map(formOf));

  if (forms.size > 1 || forms.has(null)) {
    return null;
  }

  return yield* combine({
    base: readForm(original).text,
    draft: readForm(mine).text,
    latest: incoming,
  }).pipe(Effect.catchTag("MergeFailed", () => Effect.succeed(null)));
});

export class ReviewSkillUpdate extends Query.Service<ReviewSkillUpdate>()("Skills/update", {
  error: ClientError,
  staleTime: "Infinity",
  idleTimeToLive: 0,
  args: { owner: Schema.String, name: ItemName },
  success: Schema.NullOr(UpdateReview),
}) {
  static readonly layer = this.toLayer(
    Effect.flatMap(OwnerClient, (api) =>
      stayRefused(({ owner, name }: { readonly owner: string; readonly name: ItemName }) =>
        Effect.gen(function* () {
          const found = yield* api.request(owner, (client) =>
            client("ReadSkillUpdate", { name }).pipe(
              Effect.catchTag("InvalidAction", () => Effect.succeed(null)),
            ),
          );

          if (found === null) {
            return null;
          }

          const conflicts = yield* Effect.forEach(
            planUpdate(found.base, found.current, found.update).conflicts,
            (conflict) =>
              Effect.map(mergedLines(owner, conflict), (parts) => ({
                path: conflict.path,
                base: conflict.base,
                mine: conflict.mine,
                theirs: conflict.theirs,
                executable: conflict.executable,
                parts,
              })),
            { concurrency: 2 },
          );

          return { ...found, conflicts };
        }).pipe(Effect.provideService(OwnerClient, api)),
      ),
    ),
  );
}

export const refreshUpdate = Command.make("Skills/refreshUpdate", {}, () =>
  ReviewSkillUpdate.invalidate().pipe(Effect.as(Component.noop)),
);

export const CheckOutcome = UiSchema.TaggedEnum({
  Checked: {},
  Failed: { message: Schema.String },
});

export const ApplyOutcome = UiSchema.TaggedEnum({
  Applied: {},
  Overtaken: {},
  Failed: { message: Schema.String },
});

export class CheckSources extends Command.Service<CheckSources>()("Skills/checkSources", {
  args: { owner: Schema.String },
  success: CheckOutcome,
  invalidates: ({ owner }) => [ReadSkillSources.entry({ owner })],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner }) =>
          api
            .write(
              owner,
              (connection) =>
                connection.request(
                  (client) =>
                    client("CheckSkillSources", {}).pipe(Effect.as(CheckOutcome.Checked())),
                  "page",
                ),
              { task: "check for updates" },
            )
            .pipe(
              Effect.catch((error) =>
                Effect.succeed(CheckOutcome.Failed({ message: describeFailure(error) })),
              ),
            ),
    ),
  );
}

export class ApplyUpdate extends Command.Service<ApplyUpdate>()("Skills/applyUpdate", {
  args: {
    owner: Schema.String,
    name: ItemName,
    checksum: SkillItem.fields.checksum,
    commit: GitCommit,
    choices: Schema.Array(Resolved),
  },
  success: ApplyOutcome,
  invalidates: ({ owner }) => [ReadSkillSet.entry({ owner }), ReadSkillSources.entry({ owner })],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, choices, ...request }) =>
          api
            .write(
              owner,
              (connection) =>
                connection.request((client) =>
                  client("ApplySkillUpdate", {
                    ...request,
                    choices: choices.map((choice) =>
                      "text" in choice
                        ? { path: choice.path, contents: new TextEncoder().encode(choice.text) }
                        : choice,
                    ),
                  }).pipe(
                    Effect.as(ApplyOutcome.Applied()),
                    Effect.catchTags({
                      InvalidAction: ({ reason }) =>
                        Effect.succeed(ApplyOutcome.Failed({ message: reason })),
                      ActionChanged: () => Effect.succeed(ApplyOutcome.Overtaken()),
                    }),
                  ),
                ),
              { task: "add the update to the draft" },
            )
            .pipe(
              Effect.catch((error) =>
                Effect.succeed(ApplyOutcome.Failed({ message: describeFailure(error) })),
              ),
            ),
    ),
  );
}
