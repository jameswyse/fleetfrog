import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes, randomBytes } from "@noble/hashes/utils.js";
import { Effect, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { currentFleet } from "#/rpc/fleetQuery.ts";
import { Hub, LiveFleet, watchResult, type HubState } from "#/rpc/Hub.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { copyText } from "#/ui/copyText.ts";
import { plural } from "#/ui/plural.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { Approval, type WaitingApproval } from "@fleetfrog/protocol/dashboard/approvals";
import { ApprovalFields } from "@fleetfrog/protocol/dashboard/settingApproval";
import { Platform } from "@fleetfrog/protocol/domain/machine";
import { User } from "@fleetfrog/protocol/domain/user";
import { encodePairingString } from "@fleetfrog/protocol/pairing/pairingString";
import { ItemName } from "@fleetfrog/protocol/skills/skillSet";

import { confirmVolume } from "../containers/cleanupDetails.ts";
import { confirmFiles } from "../containers/ServiceUpdate.ts";
import { addMachineCommand } from "../fleet/addMachineCommand.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { BackupKeyDialog } from "../settings/backups/BackupKeyDialog.ts";
import {
  DraftAnswer,
  DraftQuestion,
  draftQuestion,
  focusQuestion,
  SignOut,
  SignOutOutcome,
} from "../shell/SignOut.ts";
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
import { credentialFields, destructiveLabel } from "./settingDetails.ts";
import {
  describeChanges,
  includedChanges,
  leftOutOf,
  publishSummary,
  summaryId,
  type SkillChoices,
} from "./skillChanges.ts";

import type { OwnerClient } from "#/rpc/OwnerClient.ts";
import type { PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import type { PairingDetails } from "@fleetfrog/protocol/dashboard/adminSettings";

import type { Snapshot } from "../projects/directoryModel.ts";

export const ApprovalMessage = UiSchema.TaggedEnum({
  Received: { approval: Approval },
  ShowedChange: {},
  Approved: ApprovalFields,
  ConfirmedLoss: {},
  Included: { name: ItemName, included: Schema.Boolean },
  OpenedKey: {},
  ClosedKey: {},
  Declined: {},
  Answered: { approval: Approval, token: Schema.optionalKey(Schema.Redacted(Schema.String)) },
  ToggledToken: {},
  CopyToken: {},
  CopiedToken: { success: Schema.Boolean },
  Failed: { reason: Schema.String },
  SwitchedAccount: {},
  AnsweredDrafts: { answer: DraftAnswer },
  StayedSignedIn: {},
  FinishedSignOut: { outcome: SignOutOutcome },
});

export const copyToken = Command.make(
  "Approval/copyToken",
  { args: { token: Schema.Redacted(Schema.String) } },
  ({ token }) =>
    Effect.map(copyText(Redacted.value(token)), (success) =>
      ApprovalMessage.CopiedToken({ success }),
    ),
);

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

function pairingCommand(
  { endpoint, hubVersion, certificateFingerprint, postQuantumFingerprint }: PairingDetails,
  code: string,
  platform: Platform | null,
) {
  const agentUrl =
    endpoint._tag === "DashboardHost"
      ? endpoint.scheme + "://" + window.location.hostname + ":" + String(endpoint.port)
      : endpoint.url;

  return addMachineCommand(
    hubVersion,
    encodePairingString({
      code,
      agentUrl,
      certificateFingerprint,
      ...(postQuantumFingerprint !== undefined && { postQuantumFingerprint }),
    }),
    platform,
  );
}

function platformPairedAgain(
  { findings }: WaitingApproval,
  fleet: Parameters<typeof currentFleet>[0],
) {
  if (findings?._tag !== "ChangeSettings" || findings.change._tag !== "ReconnectMachine") {
    return null;
  }

  const { machineId } = findings.change.input;

  return currentFleet(fleet)?.machines.find(({ id }) => id === machineId)?.info.platform ?? null;
}

export class Decide extends Command.Service<Decide>()("web/DecideApproval", {
  args: {
    id: Schema.String,
    createToken: Schema.optionalKey(Schema.Literal(true)),
    platform: Schema.optionalKey(Platform),
    approve: Schema.NullOr(Schema.Struct({ revision: Schema.String, ...ApprovalFields })),
  },
  success: ApprovalMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => ({ id, approve, createToken, platform }) => {
      const token = createToken
        ? btoa(String.fromCharCode(...randomBytes(32)))
            .replaceAll("+", "-")
            .replaceAll("/", "_")
            .replaceAll("=", "")
        : null;

      const digest = token ? { tokenHash: bytesToHex(sha256(utf8ToBytes(token))) } : {};

      return hub
        .write(
          (client) =>
            approve === null
              ? client.Decline({ id })
              : client.Approve({ id, ...approve, ...digest }),
          { task: approve === null ? "decline the request" : "approve the request" },
        )
        .pipe(
          Effect.match({
            onSuccess: (approval) =>
              ApprovalMessage.Answered({
                approval,
                ...(token &&
                  approval._tag === "Finished" &&
                  (approval.tokenCreated || approval.pairing) && {
                    token: Redacted.make(
                      approval.pairing
                        ? pairingCommand(approval.pairing, token, platform ?? null)
                        : token,
                    ),
                  }),
              }),
            onFailure: (error) =>
              ApprovalMessage.Failed({
                reason:
                  error._tag === "HubRequestUnconfirmed"
                    ? "FleetFrog didn't confirm your answer. Check your connection, then try again."
                    : error.message,
              }),
          }),
        );
    }),
  );
}

const signOut = (args: Parameters<typeof SignOut.make>[0]) =>
  Command.map(SignOut.make(args), (outcome) => ApprovalMessage.FinishedSignOut({ outcome }));

const switchButton = Html.ref("Switch account", "button");
const focusSwitch = HtmlCommand.focus(switchButton, () => Component.noop);
const activate = Html.ref("Activate", "form");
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
  confirmedLoss: Schema.Boolean,
  left: Schema.Array(ItemName),
  showedChange: Schema.Boolean,
  showsKey: Schema.Boolean,
  token: Schema.NullOr(Schema.Redacted(Schema.String)),
  visible: Schema.Boolean,
  copied: Schema.NullOr(Schema.Boolean),
  sending: Schema.NullOr(Schema.Literals(["Approve", "Decline"])),
  failure: Schema.NullOr(Schema.String),
  switching: Schema.Literals(["No", "Pending", "Failed"]),
  question: Schema.NullOr(DraftQuestion),
});
type Model = typeof Model.Type;

function phaseOf(approval: Approval): Phase | null {
  if (approval._tag === "Waiting" || approval._tag === "Running") {
    return approval._tag;
  }

  return approval._tag === "Finished" &&
    approval.action !== "Trash" &&
    approval.action !== "CleanPackageCache" &&
    succeeded(approval)
    ? "Done"
    : null;
}

const reviewedHere = (latest: Approval, { reviewed }: Model) =>
  "revision" in latest &&
  reviewed !== null &&
  reviewed.findings !== null &&
  latest.revision === reviewed.revision &&
  reviewed.action !== "PublishSkills"
    ? reviewed
    : null;

function layoutOf(model: Model) {
  const { latest } = model;

  if (latest === null || latest._tag === "Waiting") {
    return "Review";
  }

  return phaseOf(latest) !== null && reviewedHere(latest, model) !== null ? "InPlace" : "Short";
}

function follow(model: Model, approval: Approval): Model {
  if (model.latest !== null && stages[approval._tag] < stages[model.latest._tag]) {
    return model;
  }

  if (
    model.latest?._tag === "Finished" &&
    approval._tag === "Missing" &&
    model.reviewed?.findings?._tag === "ChangeSettings" &&
    model.reviewed.findings.change._tag === "RevokeClient"
  ) {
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

  if (current.action === "ChangeSettings") {
    return { text: news ?? "", tone: "changes" };
  }

  if (news !== null) {
    return { text: `${news} ${askedForIt}`, tone: "changes" };
  }

  return showedChange
    ? { text: `The list is up to date. ${askedForIt}`, tone: "changes" }
    : { text: askedForIt };
}

const approveLabels = {
  UpdateService: "Approve update",
  CleanPackageCache: "Approve and clean up",
  CleanContainers: "Approve and delete",
  Discard: "Approve and discard",
  DeleteLibraryComment: "Delete comment",
  DeleteLibraryItem: "Delete Library item",
  DeleteProject: "Delete project",
  DeleteRecord: "Delete problem",
  DeleteSession: "Delete session",
  DeleteLibraryVersion: "Delete version",
  ClearRebuildable: "Clear build files",
  Trash: "Trash and delete caches",
  DeleteCopy: "Delete copy",
  RemoveWorktree: "Remove worktree",
  DeleteArchive: "Delete permanently",
  EmptyTrash: "Delete permanently",
  ChangeSettings: "Approve",
  EmptyTrashAutomatically: "Set Trash schedule",
  RemoveMachine: "Remove machine",
  SyncToT3Code: "Approve and sync",
  PublishSkills: "Approve and publish",
} satisfies Record<WaitingApproval["action"], string>;

function connectionProblem(
  approval: AsyncResult.AsyncResult<typeof LiveApproval.success.Type>,
  fleet: AsyncResult.AsyncResult<HubState>,
  latest: Approval | null,
) {
  const status = AsyncResult.isSuccess(fleet) ? fleet.value.status : "Connecting";

  if (status === "Reconnecting" || status === "Restarting") {
    return "FleetFrog isn't answering. Reconnecting…";
  }

  const pairsMachineAgain =
    latest?._tag === "Waiting" &&
    latest.findings?._tag === "ChangeSettings" &&
    latest.findings.change._tag === "ReconnectMachine";

  if (pairsMachineAgain && currentFleet(fleet) === null) {
    return "Connecting to FleetFrog…";
  }

  return AsyncResult.isSuccess(approval) && approval.value._tag === "Failed"
    ? "Unable to check this request. Trying again…"
    : null;
}

const lineTones = { changes: "text-changes", danger: "text-danger" } as const;

function confirmation(approval: WaitingApproval) {
  const findings = approval.findings;

  if (findings?._tag === "CleanContainers" && findings.items[0].kind === "volumes") {
    return "volume";
  }

  if (
    findings?._tag === "UpdateService" &&
    findings.action === "update" &&
    findings.review.files?.count
  ) {
    return "files";
  }

  return null;
}

function decision(
  h: H,
  model: Model,
  current: WaitingApproval,
  shown: WaitingApproval,
  connection: string | null,
  email: string,
) {
  const { text, tone, showsChange } = lineAbove(model, current, connection);
  const answering = model.sending !== null || connection !== null;

  const setting = shown.findings?._tag === "ChangeSettings" ? shown.findings : null;
  const change = setting?.change;
  const turnsOn = change?._tag === "SetBackupEncryption" && change.input.encrypted;
  const ready = current.problem === null && current.revision === shown.revision;
  const signIn = setting?.providerSignIn;
  const fields = change && ready ? credentialFields(h, change, { disabled: answering, email }) : [];

  const publishing = shown.findings?._tag === "PublishSkills" ? shown.findings : null;
  const included = publishing ? includedChanges(publishing, model.left).length : 0;

  const approval =
    included > 0
      ? `${approveLabels.PublishSkills} ${plural(included, "change")}`
      : approveLabels[shown.action];

  const actionLabel =
    shown.findings?._tag === "EmptyTrashAutomatically"
      ? `Set ${shown.findings.days}-day retention`
      : shown.findings?._tag === "UpdateService" && shown.findings.action === "restore"
        ? "Restore previous version"
        : approval;

  const deletes = shown.action !== "SyncToT3Code" && shown.action !== "PublishSkills";
  const destructive = setting ? destructiveLabel(setting) : deletes && actionLabel;

  const approveLabel = destructive || (signIn ? "Approve and sign in" : actionLabel);

  const loss = confirmation(shown);

  const controls = [
    publishing && publishing.changes.length > 0 && publishSummary(h, publishing, model.left),
    loss === "files" &&
      confirmFiles(h, { checked: model.confirmedLoss, toggle: ApprovalMessage.ConfirmedLoss() }),
    loss === "volume" &&
      confirmVolume(h, {
        checked: model.confirmedLoss,
        toggle: ApprovalMessage.ConfirmedLoss(),
      }),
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
          tone: destructive ? "danger" : "primary",
          className: "min-h-11 flex-auto",
          disabled:
            answering ||
            (loss !== null && !model.confirmedLoss) ||
            (shown.action === "PublishSkills" && included === 0) ||
            current.problem !== null ||
            current.revision !== shown.revision,
          focusableWhenDisabled: true,
          ...(fields.length
            ? { type: "submit" as const }
            : { onPress: turnsOn ? ApprovalMessage.OpenedKey() : ApprovalMessage.Approved({}) }),
        })
          .attr("aria-describedby", publishing ? `${summaryId} ${statusId}` : statusId)
          .children(
            turnsOn
              ? "Review backup key"
              : change?._tag === "ShowBackupKey"
                ? "Approve and show key"
                : approveLabel,
          ),
    ),
  ];

  const activation =
    signIn &&
    h.form.ref(activate).attrs({
      method: "post",
      action: `/auth/oidc/activate?setup=${encodeURIComponent(model.reviewed?.providerSetup ?? "")}`,
      hidden: "",
      rel: "external",
    });

  if (fields.length) {
    return [
      h.form
        .key(shown.revision)
        .class("flex flex-col gap-4")
        .attr("method", "post")
        .on("submit", ({ fields: entered }) =>
          entered.confirm !== undefined && entered.confirm !== entered.credential
            ? ApprovalMessage.Failed({ reason: "Enter the same new password twice." })
            : ApprovalMessage.Approved({
                ...(entered.currentPassword !== undefined && {
                  currentPassword: Redacted.make(entered.currentPassword),
                }),
                credential: Redacted.make(entered.credential ?? ""),
                ...(entered.accessKeyId !== undefined && {
                  accessKeyId: Redacted.make(entered.accessKeyId),
                }),
              }),
        )
        .children(fields, controls),
      activation,
    ];
  }

  return [
    ...controls,
    activation,
    turnsOn &&
      ready &&
      model.showsKey &&
      BackupKeyDialog(h, {
        key: shown.revision,
        props: { turnsOn: true, approval: true },
        onEmit: {
          Closed: ({ recipient }) =>
            recipient ? ApprovalMessage.Approved({ recipient }) : ApprovalMessage.ClosedKey(),
        },
      }),
  ];
}

const activeWords = {
  UpdateService: "Updating the service",
  CleanPackageCache: "Cleaning up",
  CleanContainers: "Deleting",
  Discard: "Discarding",
  DeleteLibraryComment: "Deleting",
  DeleteLibraryItem: "Deleting",
  DeleteProject: "Deleting",
  DeleteRecord: "Deleting",
  DeleteSession: "Deleting",
  DeleteLibraryVersion: "Deleting",
  ClearRebuildable: "Clearing build files",
  Trash: "Moving to the Trash",
  DeleteCopy: "Deleting",
  RemoveWorktree: "Removing",
  DeleteArchive: "Deleting",
  EmptyTrash: "Deleting",
  ChangeSettings: "Saving",
  EmptyTrashAutomatically: "Saving",
  RemoveMachine: "Removing",
  SyncToT3Code: "Syncing",
  PublishSkills: "Publishing",
} satisfies Record<WaitingApproval["action"], string>;

function doneWords({ action, findings }: WaitingApproval) {
  if (findings?._tag === "ChangeSettings") {
    const { change } = findings;

    if (change._tag === "PairMachine" || change._tag === "ReconnectMachine") {
      return { text: "Pairing code created", trash: false };
    }

    if (change._tag === "MoveSession") {
      return { text: "Session moved", trash: false };
    }

    if (change._tag === "DeleteProjectGroup") {
      return { text: "Group deleted", trash: false };
    }

    if (change._tag === "DismissProblem") {
      return { text: "Marked as not worth fixing", trash: false };
    }

    if (change._tag === "ReopenProblem") {
      return { text: "Problem reopened", trash: false };
    }

    if (change._tag === "CreateToken") {
      return { text: "Token created", trash: false };
    }

    if (change._tag === "RevokeClient") {
      return { text: "Access revoked", trash: false };
    }

    return {
      text:
        change._tag === "BackUpNow" || change._tag === "BackUpToFolder"
          ? "Backup requested"
          : change._tag === "ShowBackupKey"
            ? "Approved for you only"
            : "Settings saved",
      trash: false,
    };
  }

  if (action === "Discard") {
    return { text: "The changes are in the Trash", trash: true };
  }

  if (action === "EmptyTrashAutomatically") {
    return { text: "The setting is saved", trash: false };
  }

  if (action === "SyncToT3Code") {
    return { text: "Synced to T3 Code", trash: false };
  }

  if (action === "PublishSkills") {
    return { text: "Published", trash: false };
  }

  if (action === "RemoveMachine") {
    return { text: "Removed from FleetFrog", trash: false };
  }

  if (action === "ClearRebuildable") {
    return { text: "Build files cleared", trash: false };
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
  { showsKey, token, visible, copied, sending }: Model,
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

  const pairing =
    reviewed.findings?._tag === "ChangeSettings" &&
    (reviewed.findings.change._tag === "PairMachine" ||
      reviewed.findings.change._tag === "ReconnectMachine");

  const label = pairing ? "command" : "token";
  const title = pairing ? "Command" : "Token";

  const copyStatus = copied
    ? title + " copied."
    : "Couldn’t copy. Show the " + label + " and copy it yourself.";

  return [
    reviewed.action !== "ChangeSettings" &&
      statusRow(h, `${startingSentence(clientName(latest))} can see that this is done.`),
    outcomeRow.children(h.span.class("text-clean").children(text), trash && trashLink(h)),
    !token &&
      !sending &&
      reviewed.findings?._tag === "ChangeSettings" &&
      reviewed.findings.change._tag === "CreateToken" &&
      h.p
        .attr("role", "alert")
        .children(
          "The token is unavailable here. If you didn’t save it, revoke this client in Settings and create another token.",
        ),
    pairing &&
      !token &&
      !sending &&
      h.p.children("If you didn’t save the command, create another pairing code."),
    token &&
      h.div.class("space-y-3").children(
        h.p.children(
          pairing
            ? "Run this command on the machine within 10 minutes."
            : "Save this token now. You won’t see it again.",
        ),
        h.div
          .class("flex flex-wrap gap-2")
          .children(
            Button(h, { tone: "primary", onPress: ApprovalMessage.CopyToken() }).children(
              "Copy " + label,
            ),
            Button(h, { onPress: ApprovalMessage.ToggledToken() }).children(
              (visible ? "Hide " : "Show ") + label,
            ),
          ),
        h.p
          .attr("role", "status")
          .class("empty:hidden")
          .children(copied === null ? "" : copyStatus),
        visible &&
          h.label.children(
            title,
            h.input
              .attrs({ readonly: "", spellcheck: "false", translate: "no" })
              .class("block w-full select-all")
              .value(Redacted.value(token)),
          ),
      ),
    showsKey &&
      reviewed.findings?._tag === "ChangeSettings" &&
      reviewed.findings.change._tag === "ShowBackupKey" &&
      BackupKeyDialog(h, {
        key: "approved-key",
        props: { turnsOn: false },
        onEmit: { Closed: () => ApprovalMessage.ClosedKey() },
      }),
  ];
}

function review(
  h: H,
  shown: WaitingApproval,
  {
    skills,
    ...pictures
  }: {
    machines: readonly PicturedMachine[];
    projects: Snapshot | null;
    skills: SkillChoices<typeof ApprovalMessage.Type>;
  },
  phase: Phase,
  end: View.Children<typeof ApprovalMessage.Type, Hub | OwnerClient>,
  account: string,
  expiry: string | null,
) {
  const { findings, reason, requestedAt } = shown;
  const client = clientName(shown);

  const askedBy = h.span.children(
    shown.client ?? startingSentence(client),
    findings?._tag === "ChangeSettings" &&
      findings.requesterHint &&
      " (" + findings.requesterHint + ")",
    ", ",
    RelativeTime(h, { props: { at: requestedAt, format: "phrase" } }),
  );

  return approvalCard(
    h,
    phaseTitle(
      findings?._tag === "PublishSkills" && includedChanges(findings, skills.left).length > 0
        ? { ...shown, name: describeChanges(includedChanges(findings, skills.left)) }
        : shown,
      phase,
      findings,
    ),
    [
      ...(findings === null
        ? []
        : whatIsLost(h, findings, shown.revision, phase, {
            askedBy,
            machines: pictures.machines,
            skills,
          })),
      shown.checking &&
        findings === null &&
        h.p
          .class("flex items-start gap-2")
          .children(
            Spinner(h),
            shown.action === "ClearRebuildable"
              ? "Checking the build folders. This can take a few minutes."
              : "Checking what this folder holds now. This can take a few minutes.",
          ),
      findings?._tag !== "ChangeSettings" &&
        facts(h, [
          ...(findings === null ? [] : whereItIs(h, findings, shown.name, phase, pictures)),
          ["Asked by", askedBy],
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
    findings?._tag === "PublishSkills" ? "wide" : "narrow",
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
    projects: {
      query: LiveProjects,
      args: ({ props, model }) => {
        const approval = model.reviewed ?? model.latest;
        const kind = approval?._tag === "Waiting" ? approval.findings?._tag : null;

        return props.user && (kind === "DeleteProject" || kind === "DeleteRecord")
          ? { owner: props.user.id }
          : undefined;
      },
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
        confirmedLoss: false,
        left: [],
        showedChange: false,
        showsKey: false,
        token: null,
        visible: false,
        copied: null,
        sending: null,
        failure: null,
        switching: "No",
        question: null,
      }).run(focusPage),
    update: {
      Received: ($, { approval }) => {
        const next = follow($.model, approval);
        const focus = focusAfter($.model, next);

        return focus === null ? next : $.set(next).run(focus);
      },
      CopyToken: ($) =>
        $.model.token
          ? $.evolve({ copied: null }).run(copyToken.make({ token: $.model.token }))
          : $.model,
      CopiedToken: ($, { success }) => $.evolve({ copied: success }),
      ToggledToken: ($) => $.evolve({ visible: !$.model.visible }),
      Answered: ($, { approval, token }) => {
        if (approval._tag === "Waiting" && approval.providerSetup) {
          return $.evolve({ reviewed: approval }).run(
            HtmlCommand.requestSubmit(activate, ({ submitted }) =>
              submitted
                ? Component.noop
                : ApprovalMessage.Failed({ reason: "Couldn't start sign-in. Try again." }),
            ),
          );
        }

        const reviewed = $.model.reviewed;

        const showsKey =
          $.model.sending === "Approve" &&
          approval._tag === "Finished" &&
          approval.revision === reviewed?.revision &&
          reviewed.findings?._tag === "ChangeSettings" &&
          reviewed.findings.change._tag === "ShowBackupKey";

        const next = {
          ...follow($.model, approval),
          sending: null,
          showsKey,
          token: token ?? null,
        };

        const focus = focusAfter($.model, next);

        return focus === null ? next : $.set(next).run(focus);
      },
      Failed: ($, { reason }) => $.evolve({ sending: null, failure: reason }),
      ShowedChange: ($) =>
        $.model.latest?._tag === "Waiting"
          ? $.evolve({
              reviewed: $.model.latest,
              confirmedLoss: false,
              left: leftOutOf($.model.latest.findings, $.model.left),
              showsKey: false,
              showedChange: true,
              failure: null,
            }).run(focusLoss)
          : $.model,
      OpenedKey: ($) => $.evolve({ showsKey: true }),
      ClosedKey: ($) => $.evolve({ showsKey: false }),
      ConfirmedLoss: ($) => $.evolve({ confirmedLoss: !$.model.confirmedLoss }),
      Included: ($, { name, included }) =>
        $.model.latest?._tag === "Waiting" && $.model.sending === null
          ? $.evolve({
              failure: null,
              left: (left) =>
                included ? left.filter((each) => each !== name) : [...new Set([...left, name])],
            })
          : $.model,
      Approved: ($, { _tag: _, ...fields }) => {
        const { latest, reviewed, sending } = $.model;
        const platform = reviewed && platformPairedAgain(reviewed, $.queries.fleet);
        const findings = reviewed?.findings ?? null;
        const leaveOut = leftOutOf(findings, $.model.left);
        const publishes = findings?._tag === "PublishSkills" ? findings.changes.length : 0;

        return latest?._tag === "Waiting" &&
          latest.problem === null &&
          latest.revision === reviewed?.revision &&
          (!confirmation(reviewed) || $.model.confirmedLoss) &&
          (reviewed.action !== "PublishSkills" || leaveOut.length < publishes) &&
          sending === null
          ? $.evolve({ sending: "Approve", failure: null, showsKey: false }).run(
              Decide.make({
                id: $.props.id,
                approve: {
                  revision: reviewed.revision,
                  ...fields,
                  ...(leaveOut.length > 0 && { leaveOut }),
                },
                ...(platform && { platform }),
                ...(reviewed.findings?._tag === "ChangeSettings" &&
                  ["CreateToken", "PairMachine", "ReconnectMachine"].includes(
                    reviewed.findings.change._tag,
                  ) && {
                    createToken: true as const,
                  }),
              }),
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
        $.props.user === null || $.model.switching === "Pending"
          ? $.model
          : $.evolve({ switching: "Pending" }).run(
              signOut({ owner: $.props.user.id, answer: null, known: [] }),
            ),
      AnsweredDrafts: ($, { answer }) => {
        const { user } = $.props;
        const { question, switching } = $.model;

        return user === null || question === null || switching === "Pending"
          ? $.model
          : $.evolve({
              switching: "Pending",
              question: { ...question, answer },
            }).run(signOut({ owner: user.id, answer, known: question.drafts }));
      },
      StayedSignedIn: ($) => $.evolve({ question: null }).run(focusSwitch),
      FinishedSignOut: ($, { outcome: finished }) =>
        SignOutOutcome.match(finished, {
          SignedOut: () => $.model,
          Ask: ({ question }) => $.evolve({ switching: "No", question }).run(focusQuestion),
          Unconfirmed: () => $.evolve({ switching: "Failed", question: null }).run(focusSwitch),
        }),
    },
    view: (h, model) => {
      const { user } = h.props;
      const { latest, reviewed } = model;
      const now = AsyncResult.getOrElse(h.queries.now, () => Date.now());
      const connection = connectionProblem(h.queries.approval, h.queries.fleet, latest);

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
            model.question
              ? draftQuestion(h, model.question, {
                  className: "-mb-3",
                  onAnswer: (answer) => ApprovalMessage.AnsweredDrafts({ answer }),
                  onStay: ApprovalMessage.StayedSignedIn(),
                })
              : h.div.class("flex flex-col items-start gap-2").children(
                  Button(h, {
                    className: "min-h-11",
                    disabled: model.switching === "Pending",
                    focusableWhenDisabled: true,
                    onPress: ApprovalMessage.SwitchedAccount(),
                  })
                    .ref(switchButton)
                    .children("Sign in with another account"),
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

      const pictures = {
        machines: currentFleet(h.queries.fleet)?.machines ?? [],
        projects: AsyncResult.getOrElse(h.queries.projects, () => null),
      };

      const skills = {
        owner: user.id,
        left: model.left,
        disabled:
          model.sending !== null ||
          connection !== null ||
          latest._tag !== "Waiting" ||
          latest.revision !== reviewed?.revision,
        include: (name: ItemName, included: boolean) =>
          ApprovalMessage.Included({ name, included }),
      };

      if (latest._tag === "Waiting") {
        const shown = reviewed ?? latest;

        return review(
          h,
          shown,
          { ...pictures, skills },
          "Waiting",
          decision(h, model, latest, shown, connection, user.email),
          user.email,
          dayAndTime(latest.expiresAt, now),
        );
      }

      const phase = phaseOf(latest);
      const answered = reviewedHere(latest, model);

      if (phase !== null && answered !== null) {
        return review(
          h,
          answered,
          { ...pictures, skills },
          phase,
          ending(h, latest, answered, model),
          user.email,
          null,
        );
      }

      const { title, lead, text, trash } = shortPage(latest, now);
      const cleanup = latest._tag === "Finished" ? latest.cleanup : undefined;

      const group = (label: string, names: readonly string[]) =>
        names.length > 0 &&
        h.div
          .class("space-y-1")
          .children(
            h.h2.class("font-semibold").children(label),
            h.ul
              .class("wrap-anywhere")
              .children(
                names.map((name) => h.li.children(h.bdi.attr("translate", "no").children(name))),
              ),
          );

      return approvalCard(
        h,
        title,
        [
          cardHeading(h, lead),
          h.p.class("whitespace-pre-line").children(text),
          cleanup && group("Deleted", cleanup.deleted),
          cleanup && group("Unconfirmed", cleanup.unknown),
          cleanup && group("Not deleted", cleanup.notDeleted),
          trash && h.p.children(trashLink(h)),
        ],
        user.email,
        null,
      );
    },
  })
  .pipe(
    Component.provide([
      Now.layer,
      LiveProjects.layer,
      LiveApproval.layer,
      Decide.layer,
      SignOut.layer,
    ]),
  );
