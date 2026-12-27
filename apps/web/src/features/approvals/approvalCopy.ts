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

const titles = {
  Waiting: { deletes: "Permanently delete", discards: "Discard", switches: "switch", end: "?" },
  Running: {
    deletes: "Permanently deleting",
    discards: "Discarding",
    switches: "switching",
    end: "",
  },
  Done: { deletes: "Permanently deleted", discards: "Discarded", switches: "switched", end: "" },
} satisfies Record<Phase, Record<"deletes" | "discards" | "switches" | "end", string>>;

export function phaseTitle(asked: Asked, phase: Phase, findings: ApprovalFindings | null = null) {
  const { deletes, discards, switches, end } = titles[phase];

  if (asked.action === "DeleteLibraryItem") {
    return `${deletes} ${asked.name}${end}`;
  }

  const branch = findings?._tag === "Discard" ? findings.switchTo : null;
  const thenSwitches = branch === null ? "" : ` and ${switches} to ${branch}`;

  return `${discards} changes in ${asked.name}${onMachine(asked)}${thenSwitches}${end}`;
}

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

const trashedCommits = (findings: ApprovalFindings) =>
  findings._tag === "Discard" && findings.branch === null && findings.switchTo !== null
    ? findings.unpushedCommits
    : 0;

export function whatGoes(findings: ApprovalFindings, phase: Phase) {
  const [count, what, done] =
    findings._tag === "Discard"
      ? ([findings.files.length, filesAndFolders(findings.files), "discarded"] as const)
      : ([
          findings.versions.length,
          plural(findings.versions.length, "version"),
          "erased",
        ] as const);

  const commits = trashedCommits(findings);
  const verb = verbs[phase][count === 1 && commits === 0 ? "one" : "several"];
  const loss = commits === 0 ? what : `${what} and ${plural(commits, "unpushed commit")}`;

  return count === 0 ? "No changes to discard" : `${loss} ${verb} ${done}`;
}

export function howItIsLost(findings: ApprovalFindings) {
  if (findings._tag === "DeleteLibraryItem") {
    return "You can't undo this. Nothing goes to the Trash.";
  }

  const untracked = findings.files.filter(({ kind }) => kind.startsWith("Untracked")).length;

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
  const commits =
    unpushedCommits === 1
      ? "unpushed commit"
      : `${unpushedCommits.toLocaleString()} unpushed commits`;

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
  const found = findings._tag === "Discard" ? findings.files : findings.versions;
  const count = found.filter(({ isNew }) => isNew).length;

  const news =
    findings._tag === "Discard"
      ? filesAndFolders(findings.files.filter(({ isNew }) => isNew))
      : plural(count, "version");

  return count === 0
    ? null
    : `${news} ${count === 1 ? "is" : "are"} new since ${clientName(asked)} asked.`;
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
      title: phaseTitle(finished, "Done"),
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
    Succeeded: ({ result }) => ({
      title: phaseTitle(finished, "Done"),
      lead: approved,
      text:
        result._tag === "Switched"
          ? `The changes are in the Trash, and the repo is on ${result.branch}.`
          : "The changes are in the Trash.",
      trash: true,
    }),
    Skipped: ({ reason }) =>
      unchangedSince.includes(reason._tag)
        ? nothing(
            "The files changed since your review",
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
        title: phaseTitle(decided, "Running"),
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
