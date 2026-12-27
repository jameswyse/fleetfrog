import { describeOutcome } from "#/features/actions/actionCopy.ts";
import { plural } from "#/ui/plural.ts";
import { ActionOutcome } from "@fleetfrog/protocol/domain/action";

import { dayAndTime } from "./approvalTime.ts";

import type {
  Approval,
  ApprovalFindings,
  WaitingApproval,
} from "@fleetfrog/protocol/dashboard/approvals";
import type { SkipReason } from "@fleetfrog/protocol/domain/action";

type Decided = Exclude<Approval, { _tag: "Missing" | "Waiting" }>;
type Finished = Extract<Approval, { _tag: "Finished" }>;
type Asked = Pick<WaitingApproval, "action" | "name" | "machine" | "client">;
export type Phase = "Waiting" | "Running" | "Done";

export interface ShortPage {
  readonly title: string;
  readonly lead: string;
  readonly text: string;
  readonly trash: boolean;
}

const list = new Intl.ListFormat("en-AU", { type: "conjunction" });

export const clientName = ({ client }: Pick<Asked, "client">) => client ?? "the client";

export const startingSentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const onMachine = ({ machine }: Asked) => (machine === null ? "" : ` on ${machine}`);

export function question(asked: Asked, findings: ApprovalFindings | null) {
  if (asked.action === "DeleteLibraryItem") {
    return `Permanently delete ${asked.name}?`;
  }

  const discard = `Discard changes in ${asked.name}${onMachine(asked)}`;

  return findings?._tag === "Discard" && findings.switchTo !== null
    ? `${discard} and switch to ${findings.switchTo}?`
    : `${discard}?`;
}

const runningTitle = (asked: Asked) =>
  asked.action === "DeleteLibraryItem"
    ? `Deleting ${asked.name}`
    : `Discarding changes in ${asked.name}${onMachine(asked)}`;

const doneTitle = (asked: Asked) =>
  asked.action === "DeleteLibraryItem"
    ? `${asked.name} is permanently deleted`
    : `Changes discarded in ${asked.name}${onMachine(asked)}`;

export const phaseTitle = (asked: Asked, findings: ApprovalFindings, phase: Phase) =>
  ({
    Waiting: () => question(asked, findings),
    Running: () => runningTitle(asked),
    Done: () => doneTitle(asked),
  })[phase]();

const verbs = {
  Waiting: { one: "will be", several: "will be" },
  Running: { one: "is being", several: "are being" },
  Done: { one: "was", several: "were" },
} satisfies Record<Phase, { readonly one: string; readonly several: string }>;

function filesAndFolders(files: Extract<ApprovalFindings, { _tag: "Discard" }>["files"]) {
  const folders = files.filter(({ kind }) => kind === "UntrackedFolder").length;
  const single = files.length - folders;

  return list.format([
    ...(single > 0 ? [plural(single, "file")] : []),
    ...(folders > 0 ? [plural(folders, "folder")] : []),
  ]);
}

export function whatGoes(findings: ApprovalFindings, phase: Phase) {
  const [count, what, done] =
    findings._tag === "Discard"
      ? ([findings.files.length, filesAndFolders(findings.files), "discarded"] as const)
      : ([
          findings.versions.length,
          plural(findings.versions.length, "version"),
          "erased",
        ] as const);

  const verb = verbs[phase][count === 1 ? "one" : "several"];

  return count === 0 ? "No changes to discard" : `${what} ${verb} ${done}`;
}

export function howItIsLost(findings: ApprovalFindings) {
  if (findings._tag === "DeleteLibraryItem") {
    return "You can't undo this. It skips the Trash and its 30 days.";
  }

  const untracked = findings.files.filter(({ kind }) => kind !== "Changed").length;

  if (untracked === 0) {
    return null;
  }

  if (untracked === findings.files.length) {
    return untracked === 1
      ? "It's untracked, so Git has no copy of it."
      : "They're all untracked, so Git has no copy of them.";
  }

  return untracked === 1
    ? "1 is untracked, so Git has no copy of it."
    : `${untracked.toLocaleString()} are untracked, so Git has no copy of them.`;
}

export function whatStays({
  branch,
  switchTo,
  untrackedKept,
  unpushedCommits,
}: Extract<ApprovalFindings, { _tag: "Discard" }>) {
  const commits = plural(unpushedCommits, "unpushed commit");

  const trashesCommits = branch === null && switchTo !== null;

  return [
    "Changes go to the Trash. You can restore them until it's emptied.",
    trashesCommits && "Commits that aren't on a branch go there too.",
    unpushedCommits > 0 &&
      !trashesCommits &&
      `The ${commits} ${unpushedCommits === 1 ? "stays" : "stay"}${branch === null ? "" : ` on ${branch}`}.`,
    untrackedKept > 0 &&
      `${plural(untrackedKept, "untracked file or folder", "untracked files and folders")} ${untrackedKept === 1 ? "stays" : "stay"} where ${untrackedKept === 1 ? "it is" : "they are"}.`,
  ]
    .filter((sentence) => sentence !== false)
    .join(" ");
}

export function whatIsNew(findings: ApprovalFindings, asked: Asked) {
  const [count, singularName, pluralName] =
    findings._tag === "Discard"
      ? ([findings.files.filter(({ isNew }) => isNew).length, "file", "files"] as const)
      : ([findings.versions.filter(({ isNew }) => isNew).length, "version", "versions"] as const);

  return count === 0
    ? null
    : `${plural(count, singularName, pluralName)} ${count === 1 ? "is" : "are"} new since ${clientName(asked)} asked.`;
}

const unchangedSince: ReadonlyArray<SkipReason["_tag"]> = [
  "ChangedSinceInspection",
  "BranchChanged",
];

export const succeeded = ({ outcome }: Finished) =>
  outcome === null || outcome._tag === "Succeeded";

function finishedPage(finished: Finished, approved: string): ShortPage {
  const { outcome, name, machine } = finished;
  const client = clientName(finished);
  const askAgain = `Ask ${client} again if you still want this.`;
  const where = machine ?? "the machine";

  if (outcome === null) {
    return {
      title: doneTitle(finished),
      lead: approved,
      text: "Every version was erased.",
      trash: false,
    };
  }

  const nothing = (lead: string, text: string) => ({
    title: "Nothing was discarded",
    lead,
    text: `${text} ${askAgain}`,
    trash: false,
  });

  const unclear = (lead: string) => ({
    title: `Check ${name} on ${where}`,
    lead,
    text: `Some changes may already be in the Trash. Check the folder before you ask ${client} again.`,
    trash: true,
  });

  return ActionOutcome.match(outcome, {
    Succeeded: () => ({
      title: doneTitle(finished),
      lead: approved,
      text: `${describeOutcome(outcome).summary}.`,
      trash: true,
    }),
    Skipped: ({ reason }) =>
      unchangedSince.includes(reason._tag)
        ? nothing(
            "The files changed after you approved",
            `To protect the new work, ${where} stopped before changing anything.`,
          )
        : nothing(approved, `${describeOutcome(outcome).detail ?? ""}.`),
    MachineOffline: () => nothing(approved, `${where} went offline before it could start.`),
    Failed: ({ message }) => unclear(message),
    Cancelled: () => unclear("This was cancelled"),
    Interrupted: () => unclear("FleetFrog lost contact partway"),
  });
}

export function shortPage(decided: Decided, now: number): ShortPage {
  const client = clientName(decided);

  const untouched =
    decided.action === "DeleteLibraryItem"
      ? `${decided.name} is still in the Library`
      : `Nothing changed in ${decided.name}${onMachine(decided)}`;

  switch (decided._tag) {
    case "Running":
      return {
        title: runningTitle(decided),
        lead: `You approved this ${dayAndTime(decided.decidedAt, now)}`,
        text: "It's still running. You can close this page.",
        trash: false,
      };
    case "Finished":
      return finishedPage(decided, `You approved this ${dayAndTime(decided.decidedAt, now)}`);
    case "Declined":
      return {
        title: "Request declined",
        lead: untouched,
        text: `You declined this ${dayAndTime(decided.decidedAt, now)}. ${startingSentence(client)} can see that.`,
        trash: false,
      };
    case "Expired":
      return {
        title: "This request expired",
        lead: untouched,
        text: `Requests last 24 hours. Ask ${client} again if you still want this.`,
        trash: false,
      };

    default: {
      const _exhaustive: never = decided;

      return _exhaustive;
    }
  }
}
