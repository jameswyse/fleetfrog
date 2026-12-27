import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub, LiveFleet, watchResult, type HubState } from "#/rpc/Hub.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { Approval, type WaitingApproval } from "@fleetfrog/protocol/dashboard/approvals";
import { User } from "@fleetfrog/protocol/domain/user";

import {
  approvalCard,
  cardHeading,
  muted,
  pageHeading,
  row,
  statusId,
  statusRow,
  trashLink,
} from "./approvalCard.ts";
import {
  clientName,
  phaseTitle,
  shortPage,
  startingSentence,
  succeeded,
  whatIsNew,
  type Phase,
} from "./approvalCopy.ts";
import { dayAndTime } from "./approvalTime.ts";
import { facts, linkClass, lossHeading, whatIsLost, whereItIs } from "./findingsView.ts";

export const ApprovalMessage = UiSchema.TaggedEnum({
  Received: { approval: Approval },
  ShowedChange: {},
  Approved: {},
  Declined: {},
  Answered: { approval: Approval },
  Failed: { reason: Schema.String },
  SwitchedAccount: {},
  SignedOut: {},
  FailedSignOut: {},
});

export class LiveApproval extends Query.StreamService<LiveApproval>()("web/LiveApproval", {
  args: { owner: Schema.String, id: Schema.String },
  success: watchResult(Approval),
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ id }) =>
          hub.watch((client) => client.WatchApproval({ id })),
    ),
  );
}

export class Decide extends Command.Service<Decide>()("web/DecideApproval", {
  args: {
    id: Schema.String,
    approve: Schema.NullOr(Schema.Struct({ revision: Schema.String })),
  },
  success: ApprovalMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ id, approve }) =>
          hub
            .write(
              (client) =>
                approve === null ? client.Decline({ id }) : client.Approve({ id, ...approve }),
              { task: approve === null ? "decline the request" : "approve the request" },
            )
            .pipe(
              Effect.match({
                onSuccess: (approval) => ApprovalMessage.Answered({ approval }),
                onFailure: (error) =>
                  ApprovalMessage.Failed({
                    reason:
                      error._tag === "HubRequestUnconfirmed"
                        ? "FleetFrog didn't confirm your answer. Check your connection, then try again."
                        : error.message,
                  }),
              }),
            ),
    ),
  );
}

export class SignOutToSwitch extends Command.Service<SignOutToSwitch>()("web/SignOutToSwitch", {
  args: {},
  success: ApprovalMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SessionService,
      (session) => () =>
        session.signOut.pipe(
          Effect.match({
            onFailure: () => ApprovalMessage.FailedSignOut(),
            onSuccess: () => ApprovalMessage.SignedOut(),
          }),
        ),
    ),
  );
}

const outcome = Html.ref("Outcome", "div");
export const focusPage = HtmlCommand.focus(pageHeading, () => Component.noop);
export const focusLoss = HtmlCommand.focus(lossHeading, () => Component.noop);
export const focusOutcome = HtmlCommand.focus(outcome, () => Component.noop);

const stages = {
  Waiting: 0,
  Running: 1,
  Finished: 2,
  Declined: 2,
  Expired: 2,
  Missing: 2,
} satisfies Record<Approval["_tag"], number>;

const Model = Schema.Struct({
  latest: Schema.NullOr(Approval),
  reviewed: Schema.NullOr(Approval.cases.Waiting),
  showedChange: Schema.Boolean,
  sending: Schema.NullOr(Schema.Literals(["Approve", "Decline"])),
  failure: Schema.NullOr(Schema.String),
  switching: Schema.Literals(["No", "Pending", "Failed"]),
});
type Model = typeof Model.Type;

function phaseOf(approval: Approval): Phase | null {
  if (approval._tag === "Waiting" || approval._tag === "Running") {
    return approval._tag;
  }

  return approval._tag === "Finished" && succeeded(approval) ? "Done" : null;
}

const isReviewedHere = (
  latest: Approval,
  reviewed: WaitingApproval | null,
): reviewed is WaitingApproval =>
  "revision" in latest &&
  reviewed !== null &&
  reviewed.findings !== null &&
  latest.revision === reviewed.revision;

function layoutOf({ latest, reviewed }: Model) {
  if (latest === null || latest._tag === "Waiting") {
    return "Review";
  }

  return phaseOf(latest) !== null && isReviewedHere(latest, reviewed) ? "InPlace" : "Short";
}

function follow(model: Model, approval: Approval): Model {
  if (model.latest !== null && stages[approval._tag] < stages[model.latest._tag]) {
    return model;
  }

  const adopts =
    approval._tag === "Waiting" &&
    (model.reviewed === null ||
      model.reviewed.findings === null ||
      model.reviewed.revision === approval.revision);

  return { ...model, latest: approval, ...(adopts && { reviewed: approval }) };
}

function focusAfter(before: Model, after: Model) {
  const layout = layoutOf(after);

  if (before.latest === null || layout === layoutOf(before)) {
    return null;
  }

  return layout === "InPlace" ? focusOutcome : focusPage;
}

type H = Html.H<typeof ApprovalMessage.Type>;

interface Line {
  readonly text: string;
  readonly tone?: "changes" | "danger";
  readonly showsChange?: true;
}

function lineAbove(
  { reviewed, sending, failure, showedChange }: Model,
  current: WaitingApproval,
  connection: string | null,
): Line {
  if (sending !== null) {
    return { text: sending === "Approve" ? "Sending your approval…" : "Declining…" };
  }

  if (connection !== null) {
    return { text: connection };
  }

  const isStale = reviewed !== null && reviewed.revision !== current.revision;

  if (current.problem !== null) {
    return { text: current.problem, ...(isStale && { showsChange: true }) };
  }

  if (isStale) {
    return { text: "This request just changed.", tone: "changes", showsChange: true };
  }

  if (failure !== null) {
    return { text: failure, tone: "danger" };
  }

  const askedForIt = `Approve only if you asked ${clientName(current)} for this.`;
  const news = current.findings && whatIsNew(current.findings, current);

  if (news !== null) {
    return { text: `${news} ${askedForIt}`, tone: "changes" };
  }

  return showedChange
    ? { text: `The list is up to date. ${askedForIt}`, tone: "changes" }
    : { text: askedForIt };
}

const approveLabels = {
  Discard: "Approve and discard",
  DeleteLibraryItem: "Approve and delete",
  DeleteProject: "Approve and delete",
  DeleteRecord: "Approve and delete",
  DeleteSession: "Approve and delete",
  DeleteLibraryVersion: "Approve and delete",
  DeleteCopy: "Approve and delete",
  RemoveWorktree: "Approve and remove",
  EmptyTrash: "Approve and delete",
  EmptyTrashAutomatically: "Approve and save",
  RemoveMachine: "Approve and remove",
} satisfies Record<WaitingApproval["action"], string>;

function connectionProblem(
  approval: AsyncResult.AsyncResult<typeof LiveApproval.success.Type>,
  fleet: AsyncResult.AsyncResult<HubState>,
) {
  const status = AsyncResult.isSuccess(fleet) ? fleet.value.status : "Connecting";

  if (status === "Reconnecting" || status === "Restarting") {
    return "FleetFrog isn't answering. Reconnecting…";
  }

  return AsyncResult.isSuccess(approval) && approval.value._tag === "Failed"
    ? "Unable to check this request. Trying again…"
    : null;
}

const lineTones = { changes: "text-changes", danger: "text-danger" } as const;

function decision(
  h: H,
  model: Model,
  current: WaitingApproval,
  shown: WaitingApproval,
  connection: string | null,
) {
  const { text, tone, showsChange } = lineAbove(model, current, connection);
  const answering = model.sending !== null || connection !== null;

  return [
    statusRow(
      h,
      text,
      tone && lineTones[tone],
      showsChange &&
        h.button
          .attr("type", "button")
          .class(`min-h-11 shrink-0 ${linkClass}`)
          .on("click", ApprovalMessage.ShowedChange())
          .children("Show what changed"),
    ),
    h.div.class("flex flex-wrap gap-3").children(
      Button(h, {
        className: "min-h-11 flex-1",
        disabled: answering,
        focusableWhenDisabled: true,
        onPress: ApprovalMessage.Declined(),
      }).children("Decline"),
      !(shown.checking && shown.findings === null) &&
        Button(h, {
          tone: "danger",
          className: "min-h-11 flex-auto",
          disabled: answering || current.problem !== null || current.revision !== shown.revision,
          focusableWhenDisabled: true,
          onPress: ApprovalMessage.Approved(),
        })
          .attr("aria-describedby", statusId)
          .children(approveLabels[current.action]),
    ),
  ];
}

const activeWords = {
  Discard: "Discarding",
  DeleteLibraryItem: "Deleting",
  DeleteProject: "Deleting",
  DeleteRecord: "Deleting",
  DeleteSession: "Deleting",
  DeleteLibraryVersion: "Deleting",
  DeleteCopy: "Deleting",
  RemoveWorktree: "Removing",
  EmptyTrash: "Deleting",
  EmptyTrashAutomatically: "Saving",
  RemoveMachine: "Removing",
} satisfies Record<WaitingApproval["action"], string>;

function doneWords({ action, findings }: WaitingApproval) {
  if (action === "Discard") {
    return { text: "The changes are in the Trash", trash: true };
  }

  if (action === "EmptyTrashAutomatically") {
    return { text: "The setting is saved", trash: false };
  }

  if (action === "RemoveMachine") {
    return { text: "Removed from FleetFrog", trash: false };
  }

  if (findings?._tag !== "RemoveWorktree") {
    return { text: "Permanently deleted", trash: false };
  }

  if (findings.changes.length === 0) {
    return { text: "The worktree is gone", trash: false };
  }

  return findings.changesGoTo === "Trash"
    ? { text: "Removed, and its changes are in the Trash", trash: true }
    : { text: "Removed, and its changes are in a new stash", trash: false };
}

function ending(
  h: H,
  latest: Exclude<Approval, { _tag: "Missing" | "Waiting" }>,
  reviewed: WaitingApproval,
) {
  const outcomeRow = h.div
    .ref(outcome)
    .attr("tabindex", "-1")
    .class(`justify-between font-medium outline-none ${row}`);

  if (latest._tag === "Running") {
    const where = latest.machine === null ? "" : ` on ${latest.machine}`;

    return [
      statusRow(h, "You can close this page."),
      outcomeRow.children(
        h.span
          .class("flex items-center gap-2")
          .children(Spinner(h), `${activeWords[latest.action]}${where}…`),
      ),
    ];
  }

  const { text, trash } = doneWords(reviewed);

  return [
    statusRow(h, `${startingSentence(clientName(latest))} can see that this is done.`),
    outcomeRow.children(h.span.class("text-clean").children(text), trash && trashLink(h)),
  ];
}

function review(
  h: H,
  shown: WaitingApproval,
  phase: Phase,
  end: View.Children<typeof ApprovalMessage.Type, never>,
  account: string,
  expiry: string | null,
) {
  const { findings, reason, requestedAt } = shown;
  const client = clientName(shown);

  return approvalCard(
    h,
    phaseTitle(shown, phase, findings),
    [
      ...(findings === null ? [] : whatIsLost(h, findings, shown.revision, phase)),
      shown.checking &&
        findings === null &&
        h.p
          .class("flex items-start gap-2")
          .children(
            Spinner(h),
            "Checking what this folder holds now. This can take a few minutes.",
          ),
      facts(h, [
        ...(findings === null ? [] : whereItIs(h, findings, shown.name, phase)),
        [
          "Asked by",
          h.span.children(
            startingSentence(client),
            ", ",
            RelativeTime(h, { props: { at: requestedAt, format: "phrase" } }),
          ),
        ],
      ]),
      reason !== null &&
        h.div
          .class("border-t border-line pt-4")
          .children(
            h.p.class(muted).children(`In ${client}'s words`),
            h.blockquote
              .attr("dir", "auto")
              .class("mt-1 border-s-2 border-line ps-3")
              .children(reason),
          ),
      ...end,
    ],
    account,
    expiry,
  );
}

export const ApprovalPage = Html.component({
  name: "ApprovalPage",
  props: Schema.Struct({ id: Schema.String, user: Schema.NullOr(User) }),
  model: Model,
  message: ApprovalMessage,
  queries: {
    approval: {
      query: LiveApproval,
      args: ({ props }) => (props.user ? { owner: props.user.id, id: props.id } : undefined),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && result.value._tag === "Ready"
          ? ApprovalMessage.Received({ approval: result.value.value })
          : undefined,
    },
    fleet: { query: LiveFleet, args: () => ({}) },
    now: { query: Now, args: () => ({}) },
  },
})
  .make({
    init: ($) =>
      $.set({
        latest: null,
        reviewed: null,
        showedChange: false,
        sending: null,
        failure: null,
        switching: "No",
      }).run(focusPage),
    update: {
      Received: ($, { approval }) => {
        const next = follow($.model, approval);
        const focus = focusAfter($.model, next);

        return focus === null ? next : $.set(next).run(focus);
      },
      Answered: ($, { approval }) => {
        const next = { ...follow($.model, approval), sending: null };
        const focus = focusAfter($.model, next);

        return focus === null ? next : $.set(next).run(focus);
      },
      Failed: ($, { reason }) => $.evolve({ sending: null, failure: reason }),
      ShowedChange: ($) =>
        $.model.latest?._tag === "Waiting"
          ? $.evolve({ reviewed: $.model.latest, showedChange: true, failure: null }).run(focusLoss)
          : $.model,
      Approved: ($) => {
        const { latest, reviewed, sending } = $.model;

        return latest?._tag === "Waiting" &&
          latest.problem === null &&
          latest.revision === reviewed?.revision &&
          sending === null
          ? $.evolve({ sending: "Approve", failure: null }).run(
              Decide.make({ id: $.props.id, approve: { revision: reviewed.revision } }),
            )
          : $.model;
      },
      Declined: ($) =>
        $.model.latest?._tag === "Waiting" && $.model.sending === null
          ? $.evolve({ sending: "Decline", failure: null }).run(
              Decide.make({ id: $.props.id, approve: null }),
            )
          : $.model,
      SwitchedAccount: ($) =>
        $.model.switching === "Pending"
          ? $.model
          : $.evolve({ switching: "Pending" }).run(SignOutToSwitch.make({})),
      SignedOut: ($) => $.model,
      FailedSignOut: ($) => $.evolve({ switching: "Failed" }),
    },
    view: (h, model) => {
      const { user } = h.props;
      const { latest, reviewed } = model;
      const now = AsyncResult.getOrElse(h.queries.now, () => Date.now());
      const connection = connectionProblem(h.queries.approval, h.queries.fleet);

      if (user === null) {
        return approvalCard(
          h,
          "Approve a request",
          [
            cardHeading(h, "Turn on sign-in to approve requests"),
            h.p.children(
              "Sign-in is off, so anyone who can open this dashboard could approve this. Remove FLEETFROG_AUTH_MODE from the hub's environment and deploy it again, then open this link again.",
            ),
          ],
          null,
          null,
        );
      }

      if (latest === null) {
        return approvalCard(
          h,
          "Approve a request",
          [
            h.p
              .attr("role", "status")
              .class(muted)
              .children(
                h.span
                  .key(connection ?? "checking")
                  .class("appears-late")
                  .children(connection ?? "Checking this request…"),
              ),
          ],
          user.email,
          null,
        );
      }

      if (latest._tag === "Missing") {
        return approvalCard(
          h,
          "Nothing to approve here",
          [
            cardHeading(h, `No request for ${user.email}`),
            h.p.children("It may belong to another account, or have been removed."),
            h.div.class("flex flex-col items-start gap-2").children(
              Button(h, {
                className: "min-h-11",
                disabled: model.switching === "Pending",
                focusableWhenDisabled: true,
                onPress: ApprovalMessage.SwitchedAccount(),
              }).children("Sign in with another account"),
              h.p
                .attr("role", "alert")
                .class("text-danger empty:hidden")
                .children(
                  model.switching === "Failed" ? "Couldn't confirm sign-out. Try again." : "",
                ),
            ),
          ],
          null,
          null,
        );
      }

      if (latest._tag === "Waiting") {
        const shown = reviewed ?? latest;

        return review(
          h,
          shown,
          "Waiting",
          decision(h, model, latest, shown, connection),
          user.email,
          dayAndTime(latest.expiresAt, now),
        );
      }

      const phase = phaseOf(latest);

      if (phase !== null && isReviewedHere(latest, reviewed)) {
        return review(h, reviewed, phase, ending(h, latest, reviewed), user.email, null);
      }

      const { title, lead, text, trash } = shortPage(latest, now);

      return approvalCard(
        h,
        title,
        [cardHeading(h, lead), h.p.children(text), trash && h.p.children(trashLink(h))],
        user.email,
        null,
      );
    },
  })
  .pipe(Component.provide([Now.layer, LiveApproval.layer, Decide.layer, SignOutToSwitch.layer]));
