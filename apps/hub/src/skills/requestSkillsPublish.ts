import { Array as Arr, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { AskToPublish } from "@fleetfrog/protocol/skills/skillSet";

import { askForApproval, lockRequests } from "../approvals/approvalRequests.ts";
import { rejectSetting } from "../approvals/reviewSettings.ts";
import { showUnseen, shownClient } from "../approvals/untrustedText.ts";
import { revisionOf } from "../client/settingActions.ts";
import { publishDraft } from "./publishSkills.ts";
import { lockSkills, readDraft, readPublished } from "./skillStorage.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { DraftChange } from "@fleetfrog/protocol/skills/skillSet";

import type { Grant, RequestRow } from "../approvals/approvalRequests.ts";

const chooseChanges = (draft: readonly DraftChange[], names: AskToPublish["names"]) =>
  names ? draft.filter(({ name }) => names.includes(name)) : draft;

const describeChanges = (names: ReadonlyArray<string>) =>
  names.length === 1 && names[0] ? names[0] : `${names.length} changes`;

export const requestSkillsPublish = Effect.fn("Approvals.requestSkillsPublish")(function* (
  caller: Grant,
  { names }: AskToPublish,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockRequests(caller.owner);
      yield* caller.skillsEdit;

      const draft = yield* readDraft(caller.owner);
      const chosen = chooseChanges(draft, names);

      if (chosen.length === 0 || (names && chosen.length !== new Set(names).size)) {
        return yield* new InvalidAction({
          reason:
            draft.length === 0
              ? "The draft has no changes to publish."
              : `Choose from the changes in the draft: ${draft.map(({ name }) => name).join(", ")}.`,
        });
      }

      return yield* askForApproval(caller, {
        action: "PublishSkills",
        target: "skills",
        name: describeChanges(chosen.map(({ name }) => name)),
        input: names ? { names } : {},
        revision: revisionOf(
          "PublishSkills",
          chosen.map(({ name, item }) => [name, item?.checksum ?? null]),
        ),
        seen: [],
      });
    }),
  );
});

const decodeInput = Schema.decodeUnknownEffect(AskToPublish);

export const reviewSkillsPublish = Effect.fnUntraced(function* (
  owner: UserId,
  request: RequestRow,
  lock?: "forDecision",
) {
  if (lock) {
    yield* lockSkills(owner);
  }

  const { names } = yield* decodeInput(request.input_json);
  const published = yield* readPublished(owner);
  const changes = chooseChanges(yield* readDraft(owner), names);
  const after = published?.number ?? null;

  const publish = Effect.fnUntraced(
    function* (leaveOut: ReadonlyArray<string>) {
      if (leaveOut.some((left) => !changes.some(({ name }) => name === left))) {
        return yield* rejectSetting("Choose from the changes in this request.");
      }

      const included = changes
        .filter(({ name }) => !leaveOut.includes(name))
        .map(({ name, item }) => ({ name, checksum: item?.checksum ?? null }));

      return Arr.isArrayNonEmpty(included)
        ? yield* publishDraft(
            owner,
            { after, changes: included },
            shownClient(request.label) ?? "A connected client",
          )
        : yield* rejectSetting("Include at least one change.");
    },
    Effect.catchTag("InvalidAction", ({ reason }) => Effect.fail(rejectSetting(reason))),
  );

  return {
    title: changes.length > 0 ? describeChanges(changes.map(({ name }) => name)) : undefined,
    machine: undefined,
    facts: [after, changes.map(({ name, item }) => [name, item?.checksum ?? null])],
    problem: changes.length > 0 ? null : "The draft no longer has these changes.",
    describe: (): ApprovalFindings | null =>
      request.permitted
        ? {
            _tag: "PublishSkills",
            after,
            changes: changes.map(({ name, item, editedAt, editedBy }) => ({
              name,
              before: published?.items.find((each) => each.name === name) ?? null,
              after: item,
              editedAt,
              editedBy: editedBy && showUnseen(editedBy),
            })),
          }
        : null,
    publish,
  };
});
