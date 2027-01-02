import { DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { PersonalSetting } from "@fleetfrog/protocol/dashboard/settingApproval";

import { canSeeApproval, findRequest } from "../../approvals/approvalRequests.ts";
import { OpenReviews } from "../../approvals/openReviews.ts";
import { PersonalDeletion } from "../../approvals/personalDeletions.ts";
import { decodeRequestedSetting } from "../../approvals/reviewSettings.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { RequestRow } from "../../approvals/approvalRequests.ts";

const canReview = Effect.fnUntraced(function* (request: RequestRow) {
  const { role, action, permitted } = request;

  if (!permitted || !canSeeApproval(role, action)) {
    return false;
  }

  if (
    role === "admin" ||
    action === "PublishSkills" ||
    Object.hasOwn(PersonalDeletion.cases, action)
  ) {
    return true;
  }

  if (action !== "ChangeSettings") {
    return false;
  }

  const { change } = yield* decodeRequestedSetting(request.input_json);

  return Schema.is(PersonalSetting)(change);
});

const decodeIds = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, expiresAt: Schema.DateTimeUtcFromDate })),
);

export const waitingApprovals = Effect.fnUntraced(function* (
  owner: UserId,
  since: DateTime.Utc,
  now: DateTime.Utc,
  covered: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;
  const open = yield* OpenReviews;
  const cutoff = DateTime.subtract(now, { minutes: 2 });
  const openCutoff = DateTime.subtract(now, { minutes: 10 });

  const waiting =
    yield* sql`select id,expires_at as "expiresAt" from approval_requests where owner=${owner}
      and requested_at>${DateTime.formatIso(since)}
      and decision is null and expires_at>${DateTime.formatIso(now)}`.pipe(
      Effect.flatMap(decodeIds),
    );

  const pending = waiting.map(({ id }) => id);

  const eligible = yield* Effect.filter(
    waiting,
    Effect.fnUntraced(function* ({ id }) {
      if (covered.includes(id)) {
        return false;
      }

      const request = yield* findRequest(owner, id);

      return (
        request !== undefined &&
        DateTime.isLessThanOrEqualTo(request.requested_at, cutoff) &&
        (DateTime.isLessThanOrEqualTo(request.requested_at, openCutoff) ||
          !open.includes(owner, id)) &&
        !request.expired &&
        request.decision === null &&
        (yield* canReview(request))
      );
    }),
  );

  return { pending, eligible };
});
