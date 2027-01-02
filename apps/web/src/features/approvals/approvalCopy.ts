import { Schema } from "effect";

import { describeOutcome } from "#/features/actions/actionCopy.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";
import { ActionOutcome } from "@fleetfrog/protocol/domain/action";
import { cacheName } from "@fleetfrog/protocol/domain/packageCaches";
import { ItemName } from "@fleetfrog/protocol/skills/skillSet";

import { brokenClones } from "../cleanup/borrowingClones.ts";
import { cleanupLabels, cleanupLoss } from "../containers/cleanupDetails.ts";
import { serviceWarning } from "../containers/ServiceUpdate.ts";
import { cacheEffect } from "../repositories/cleanup/cacheCopy.ts";
import { dayAndTime } from "./approvalTime.ts";
import { copiesGoing, emptyingNote } from "./automaticEmptying.ts";
import { removalNote } from "./machineRemoval.ts";
import { joined, lossesOf, trashedItems } from "./removalCopy.ts";

import type {
  Approval,
  ApprovalFindings,
  WaitingApproval,
} from "@fleetfrog/protocol/dashboard/approvals";
import type { ActionResult, SkipReason } from "@fleetfrog/protocol/domain/action";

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

export const clientName = ({ client }: Pick<Asked, "client">) => client ?? "the client";

export const startingSentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const isItemName = Schema.is(ItemName);

const onMachine = ({ machine }: Asked) => (machine === null ? "" : ` on ${machine}`);

const titles = {
  Waiting: {
    deletes: "Permanently delete",
    discards: "Discard",
    removes: "Remove",
    switches: "switch",
    end: "?",
  },
  Running: {
    deletes: "Permanently deleting",
    discards: "Discarding",
    removes: "Removing",
    switches: "switching",
    end: "",
  },
  Done: {
    deletes: "Permanently deleted",
    discards: "Discarded",
    removes: "Removed",
    switches: "switched",
    end: "",
  },
} satisfies Record<Phase, Record<"deletes" | "discards" | "removes" | "switches" | "end", string>>;

export function phaseTitle(asked: Asked, phase: Phase, findings: ApprovalFindings | null = null) {
  const { deletes, discards, removes, switches, end } = titles[phase];

  if (asked.action === "CleanPackageCache") {
    const verb = { Waiting: "Clean up", Running: "Cleaning up", Done: "Cleaned up" }[phase];

    return `${verb} the ${asked.name}${onMachine(asked)}${end}`;
  }

  if (asked.action === "UpdateService") {
    const restore = findings?._tag === "UpdateService" && findings.action === "restore";

    const verb = { Done: "Changed", Running: "Changing", Waiting: restore ? "Restore" : "Update" }[
      phase
    ];

    return verb + " " + asked.name + onMachine(asked) + end;
  }

  if (asked.action === "SyncToT3Code") {
    const verb = { Done: "Synced", Running: "Syncing", Waiting: "Sync" }[phase];

    return `${verb} ${asked.name} to T3 Code${end}`;
  }

  if (asked.action === "PublishSkills") {
    const verb = { Done: "Published", Running: "Publishing", Waiting: "Publish" }[phase];

    if (phase !== "Waiting" && findings === null && !isItemName(asked.name)) {
      return `${verb} your skill changes`;
    }

    return `${verb} ${asked.name}${end}`;
  }

  if (asked.action === "ChangeSettings") {
    return phase === "Waiting" ? asked.name + "?" : `Approved "${asked.name}"`;
  }

  if (asked.action === "DeleteLibraryComment") {
    return `${deletes} the comment on “${asked.name}”${end}`;
  }

  if (asked.action === "DeleteSession") {
    const title = findings?._tag === "DeleteSession" ? findings.title : null;

    const label = findings?._tag === "DeleteSession" ? findings.session : asked.name;

    return `${deletes} the session ${title ? "“" + title + "”" : label}${end}`;
  }

  if (asked.action === "DeleteProject" || asked.action === "DeleteRecord") {
    const kind = asked.action === "DeleteProject" ? "project" : "problem";

    return `${deletes} the ${kind} “${asked.name}”${end}`;
  }

  if (asked.action === "Trash") {
    const copy = asked.name + onMachine(asked);

    return phase === "Waiting"
      ? `Move ${copy} to the Trash and delete its caches?`
      : `${phase === "Done" ? "Moved" : "Moving"} ${copy} to the Trash`;
  }

  if (asked.action === "RemoveWorktree") {
    return `${removes} the worktree ${asked.name}${onMachine(asked)}${end}`;
  }

  if (asked.action === "RemoveMachine") {
    return `${removes} ${asked.name} from FleetFrog${end}`;
  }

  if (asked.action === "DeleteArchive") {
    return `${deletes} ${asked.name} from the shared archive${end}`;
  }

  if (asked.action === "EmptyTrashAutomatically") {
    return phase === "Waiting"
      ? `Empty the Trash automatically ${asked.name}?`
      : `The Trash now empties automatically ${asked.name}`;
  }

  if (asked.action !== "Discard") {
    return `${deletes} ${asked.name}${onMachine(asked)}${end}`;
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

  return joined([
    ...(single > 0 ? [plural(single, "file")] : []),
    ...(folders > 0 ? [plural(folders, "folder")] : []),
  ]);
}

const trashedCommits = (findings: ApprovalFindings) =>
  findings._tag === "Discard" && findings.branch === null && findings.switchTo !== null
    ? findings.unpushedCommits
    : 0;

function lostForGood(losses: ReadonlyArray<string>, phase: Phase) {
  const [first] = losses;
  const single = losses.length === 1 && first?.startsWith("1 ") === true;

  return `${joined(losses)} ${verbs[phase][single ? "one" : "several"]} lost for good`;
}

export function whatGoes(findings: ApprovalFindings, phase: Phase) {
  if (findings._tag === "Trash") {
    return "Cache folders to delete permanently";
  }

  if (findings._tag === "UpdateService") {
    return findings.action === "restore" ? "Previous version" : "Service update";
  }

  if (findings._tag === "CleanPackageCache") {
    return cacheName(findings.cache.tool);
  }

  if (findings._tag === "CleanContainers") {
    return findings.items[0].kind === "volumes"
      ? "Unused volume"
      : cleanupLabels[findings.items[0].kind];
  }

  if (findings._tag === "ClearRebuildable") {
    return "Build folders";
  }

  if (
    findings._tag === "ChangeSettings" ||
    findings._tag === "SyncToT3Code" ||
    findings._tag === "PublishSkills"
  ) {
    return phase === "Waiting" ? "What will change" : "What you approved";
  }

  if (findings._tag === "EmptyTrashAutomatically") {
    return copiesGoing(findings);
  }

  if (findings._tag === "RemoveMachine") {
    return `Its settings and performance history ${verbs[phase].several} deleted for good`;
  }

  if (findings._tag === "DeleteProject") {
    const { openProblems, closedProblems, links, references } = findings;

    const linksLost = links.length + references.length;

    const losses = [
      ...(openProblems.length ? [plural(openProblems.length, "open problem")] : []),
      ...(closedProblems ? [plural(closedProblems, "closed problem")] : []),
      ...(linksLost ? [plural(linksLost, "link")] : []),
    ];

    return losses.length
      ? lostForGood(losses, phase)
      : `This project ${verbs[phase].one} lost for good`;
  }

  if (findings._tag === "DeleteRecord") {
    return lostForGood(
      [
        "The problem",
        plural(findings.reports, "report"),
        ...(findings.updateTexts?.length ? [plural(findings.updateTexts.length, "update")] : []),
      ],
      phase,
    );
  }

  if (findings._tag === "DeleteSession") {
    return lostForGood(
      [
        "The session",
        ...(findings.copies ? [plural(findings.copies, "other copy", "other copies")] : []),
        ...(findings.subagents ? [plural(findings.subagents, "subagent")] : []),
        findings.copies || findings.subagents ? "their token counts" : "its token counts",
      ],
      phase,
    );
  }

  if (findings._tag === "DeleteLibraryComment") {
    return `The comment ${verbs[phase].one} lost for good`;
  }

  if (findings._tag === "DeleteLibraryVersion") {
    return lostForGood([plural(findings.files.length, "file")], phase);
  }

  if (findings._tag === "DeleteArchive") {
    return "Saved copies";
  }

  if (findings._tag === "EmptyTrash") {
    const { items } = findings;

    return `${trashedItems(findings)} ${verbs[phase][items.length === 1 ? "one" : "several"]} deleted for good`;
  }

  if (findings._tag === "DeleteCopy" || findings._tag === "RemoveWorktree") {
    const losses = lossesOf(findings);

    if (losses.length > 0) {
      return lostForGood(losses, phase);
    }

    return findings._tag === "DeleteCopy"
      ? "FleetFrog found nothing that's only in this copy"
      : "Nothing is lost for good";
  }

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

export function howItIsLost(findings: ApprovalFindings, phase: Phase) {
  if (findings._tag === "Trash") {
    if (phase !== "Waiting") {
      return null;
    }

    const { linkedWorktrees, emptyTrashDays } = findings;

    const copy = linkedWorktrees
      ? `The copy and ${plural(linkedWorktrees, "linked worktree")} go`
      : "The copy goes";

    const target = linkedWorktrees ? "them" : "it";

    const deadline =
      emptyTrashDays === null
        ? `You can restore ${target} until the Trash is emptied.`
        : `FleetFrog deletes ${target} after ${plural(emptyTrashDays, "day")}.`;

    const clones =
      findings.borrowingClones === undefined
        ? ""
        : ` ${brokenClones(findings.borrowingClones, "Trash")}`;

    return `${copy} to the Trash. ${deadline} You can't restore anything in the cache folders.${clones}`;
  }

  if (findings._tag === "UpdateService") {
    return serviceWarning(findings.action);
  }

  if (findings._tag === "CleanPackageCache") {
    return phase === "Waiting" ? cacheEffect(findings.cache.tool) : null;
  }

  if (findings._tag === "CleanContainers") {
    return phase === "Waiting" ? cleanupLoss(findings.items) : null;
  }

  if (findings._tag === "ClearRebuildable") {
    return phase === "Waiting"
      ? "Everything in these folders will be deleted for good, including any files you saved there."
      : null;
  }

  if (findings._tag === "ChangeSettings" || findings._tag === "PublishSkills") {
    return null;
  }

  if (findings._tag === "SyncToT3Code") {
    const archives = findings.projects.some(({ machines }) =>
      machines.some(({ changes }) => changes.some(({ _tag }) => _tag === "Archive")),
    );

    return archives && phase === "Waiting"
      ? "Old projects are archived, not deleted. To bring one back, open Settings › Projects in T3 Code."
      : null;
  }

  if (findings._tag === "EmptyTrashAutomatically") {
    return emptyingNote(findings);
  }

  if (findings._tag === "RemoveMachine") {
    return removalNote(findings);
  }

  if (findings._tag === "RemoveWorktree") {
    return findings.lost.length > 0 ? "You can't undo this." : null;
  }

  if (findings._tag === "EmptyTrash") {
    return "You can't undo this.";
  }

  if (findings._tag !== "Discard") {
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
  const client = clientName(asked);

  if (
    findings._tag === "ChangeSettings" ||
    findings._tag === "EmptyTrashAutomatically" ||
    findings._tag === "RemoveMachine"
  ) {
    const subject = findings._tag === "RemoveMachine" ? "This machine" : "This setting";

    return findings.changedSinceAsked
      ? `${subject} has changed since ${client} asked, so what it told you may be out of date.`
      : null;
  }

  if (findings._tag === "EmptyTrash") {
    return findings.alreadyGone === 0
      ? null
      : `FleetFrog can't find ${plural(findings.alreadyGone, "item")} ${client} asked about, so ${findings.alreadyGone === 1 ? "it isn't" : "they aren't"} included.`;
  }

  if (
    findings._tag === "DeleteCopy" ||
    findings._tag === "RemoveWorktree" ||
    findings._tag === "Trash"
  ) {
    const groups =
      findings._tag === "Trash"
        ? [findings.caches]
        : findings._tag === "DeleteCopy"
          ? findings.lost
          : [...findings.lost, ...findings.changes];

    const marked = groups.some(({ items }) => items.some(({ isNew }) => isNew));

    return findings.changedSinceAsked
      ? `This folder has changed since ${client} asked, so what it told you may be out of date.${marked ? " New items are marked." : ""}`
      : null;
  }

  if (findings._tag !== "Discard" && findings._tag !== "DeleteLibraryItem") {
    return null;
  }

  const found = findings._tag === "Discard" ? findings.files : findings.versions;
  const count = found.filter(({ isNew }) => isNew).length;

  const news =
    findings._tag === "Discard"
      ? filesAndFolders(findings.files.filter(({ isNew }) => isNew))
      : plural(count, "version");

  return count === 0 ? null : `${news} ${count === 1 ? "is" : "are"} new since ${client} asked.`;
}

const unchangedSince: ReadonlyArray<SkipReason["_tag"]> = [
  "ChangedSinceInspection",
  "BranchChanged",
];

export const succeeded = ({ outcome }: Finished) =>
  outcome === null || outcome._tag === "Succeeded";

const nothingTitles = {
  UpdateService: "The service did not change",
  CleanPackageCache: "Cleanup did not start",
  CleanContainers: "Nothing was deleted",
  Discard: "Nothing was discarded",
  DeleteLibraryComment: "Nothing was deleted",
  DeleteLibraryItem: "Nothing was deleted",
  DeleteProject: "Nothing was deleted",
  DeleteRecord: "Nothing was deleted",
  DeleteSession: "Nothing was deleted",
  DeleteLibraryVersion: "Nothing was deleted",
  ClearRebuildable: "No build files were cleared",
  Trash: "Nothing moved to the Trash",
  DeleteArchive: "Nothing was deleted",
  DeleteCopy: "Nothing was deleted",
  RemoveWorktree: "Nothing was removed",
  EmptyTrash: "Nothing was deleted",
  ChangeSettings: "Nothing changed",
  EmptyTrashAutomatically: "Nothing changed",
  RemoveMachine: "Nothing was removed",
  SyncToT3Code: "Nothing was synced",
  PublishSkills: "Nothing was published",
} satisfies Record<Asked["action"], string>;

const mayBePartDone = {
  UpdateService: "Check the service in Containers.",
  CleanPackageCache: "Check the cache before trying again.",
  CleanContainers: "Some items may already be gone.",
  Discard: "Some changes may already be in the Trash.",
  DeleteLibraryComment: "Check whether the comment was deleted.",
  DeleteLibraryItem: "Some versions may already be gone.",
  DeleteProject: "Check whether it was deleted.",
  DeleteRecord: "Check whether it was deleted.",
  DeleteSession: "Check whether it was deleted.",
  DeleteLibraryVersion: "Check whether it was deleted.",
  ClearRebuildable: "Some build files may already be gone.",
  Trash: "The copy may be in the Trash and some caches may be gone.",
  DeleteArchive: "Some saved copies may already be gone.",
  DeleteCopy: "Some files may already be gone.",
  RemoveWorktree: "It may be partly removed.",
  EmptyTrash: "Some files may already be gone.",
  ChangeSettings: "The setting may already be saved.",
  EmptyTrashAutomatically: "The setting may already be saved.",
  RemoveMachine: "It may already be removed.",
  SyncToT3Code: "Some projects may already be synced.",
  PublishSkills: "They may already be published.",
} satisfies Record<Asked["action"], string>;

function describeDone(result: ActionResult, { action, machine }: Finished) {
  if (result._tag === "Trashed") {
    return result.freedBytes > 0
      ? `Deleted ${formatBytes(result.freedBytes)} of caches. Restoring the copy won't bring those files back.`
      : "No cache space was freed.";
  }

  if (result._tag === "Switched") {
    return `The changes are in the Trash, and the repo is on ${result.branch}.`;
  }

  if (action === "Discard") {
    return "The changes are in the Trash.";
  }

  if (action === "ClearRebuildable") {
    return "The code is still there. You may need to reinstall dependencies or rebuild.";
  }

  if (result._tag === "WorktreeRemoved" && result.stashedFiles > 0) {
    return "Its changes are in a new stash in the repo.";
  }

  if (result._tag === "WorktreeRemoved" && result.discardedFiles > 0) {
    return "Its changes are in the Trash.";
  }

  if (action === "DeleteArchive") {
    return "The selected copies are gone from the shared archive.";
  }

  return action === "EmptyTrash"
    ? "Nothing on the page is in the Trash any more."
    : `The folder is gone from ${machine ?? "the machine"}.`;
}

function describeSaved({ action, name }: Finished) {
  if (action === "UpdateService") {
    return "Docker kept the mounted data.";
  }

  if (action === "CleanPackageCache") {
    return "The cleanup command finished.";
  }

  if (action === "CleanContainers") {
    return "The selected items were permanently deleted.";
  }

  if (action === "DeleteSession") {
    return "The hub won't collect this session again.";
  }

  if (action === "DeleteProject") {
    return "Your files, sessions and Library items stay. The hub erases the project's event history in the background.";
  }

  if (action === "DeleteRecord") {
    return "Your sessions and Library files stay.";
  }

  if (action === "DeleteLibraryComment") {
    return "The file or folder and its other comments are still in the Library.";
  }

  if (action === "DeleteLibraryVersion") {
    return "The other versions are still in the Library.";
  }

  if (action === "ChangeSettings") {
    return "You can check the result in Settings.";
  }

  if (action === "PublishSkills") {
    return isItemName(name)
      ? "You can go back to an earlier version at any time."
      : "Versions shows what was published. You can go back to an earlier version at any time.";
  }

  if (action === "SyncToT3Code") {
    return "Every change you approved was made.";
  }

  if (action === "EmptyTrashAutomatically") {
    return "FleetFrog deletes each copy once it has been in the Trash that long.";
  }

  return action === "RemoveMachine"
    ? "Files on the machine stay. To use it with FleetFrog again, pair it again."
    : "Every version was erased.";
}

function finishedPage(finished: Finished, approved: string): ShortPage {
  const { action, outcome, name, machine, done, kept } = finished;
  const client = clientName(finished);
  const askAgain = `Ask ${client} again if you still want this.`;
  const where = machine ?? "the machine";

  if (action === "CleanPackageCache") {
    const report = finished.cache;
    const result = report?.result;
    const subject = `the ${name}${onMachine(finished)}`;
    const now = result && "nowBytes" in result ? result.nowBytes : undefined;
    const before = report ? `Before ${formatBytes(report.beforeBytes)}` : approved;

    return {
      title:
        result?._tag === "Cleaned"
          ? phaseTitle(finished, "Done")
          : result?._tag === "Skipped"
            ? `Skipped ${subject}`
            : `Check ${subject}`,
      lead: now === undefined ? before : `${before} · Now ${formatBytes(now)}`,
      text:
        result?._tag === "Cleaned"
          ? approved
          : (result?.message ??
            "FleetFrog couldn't confirm the cleanup. Check the cache before trying again."),
      trash: false,
    };
  }

  if (outcome === null) {
    return {
      title: phaseTitle(finished, "Done"),
      lead: approved,
      text: describeSaved(finished),
      trash: false,
    };
  }

  if (action === "UpdateService" && outcome._tag === "Failed") {
    return { title: "Check the service", lead: approved, text: outcome.message, trash: false };
  }

  if (action === "SyncToT3Code" && outcome._tag === "Failed") {
    return {
      title: "Check the sync",
      lead: approved,
      text: `${outcome.message}\nTo see what's left, open Sync to T3 Code in Projects.`,
      trash: false,
    };
  }

  if (action === "CleanContainers" && outcome._tag === "Failed") {
    return {
      title: finished.cleanup?.unknown.length
        ? "Deletion unconfirmed"
        : done === 0
          ? "Nothing was deleted"
          : `Deleted ${done} of ${plural(done + kept, "item")}`,
      lead: finished.cleanup ? `${startingSentence(finished.cleanup.kind)} on ${where}` : approved,
      text: outcome.message,
      trash: false,
    };
  }

  if (action === "ChangeSettings" && outcome._tag === "Failed") {
    if (machine !== null) {
      return {
        title: "Check agent settings on " + machine,
        lead: approved,
        text: outcome.message,
        trash: false,
      };
    }

    return {
      title: "The account couldn’t be deleted",
      lead: outcome.message,
      text: "Check Users before you try again.",
      trash: false,
    };
  }

  if (done > 0 && kept > 0) {
    const { summary, detail } = describeOutcome(outcome);

    if (action === "DeleteArchive") {
      return {
        title: `${done} of ${plural(done + kept, "saved copy", "saved copies")} deleted`,
        lead: approved,
        text: `${(detail ?? summary).replace(/\.$/, "")}. Check the shared archive before you ask ${client} again.`,
        trash: false,
      };
    }

    if (action === "ClearRebuildable") {
      const reason = detail ?? summary;

      return {
        title: `Cleared build files in ${done} of ${plural(done + kept, "copy", "copies")}`,
        lead: approved,
        text:
          outcome._tag === "Interrupted" ||
          outcome._tag === "Failed" ||
          outcome._tag === "Cancelled"
            ? `${mayBePartDone[action]} ${reason}`
            : reason,
        trash: false,
      };
    }

    return {
      title: `${done.toLocaleString()} of ${plural(done + kept, "item")} deleted`,
      lead: approved,
      text: `FleetFrog couldn't confirm that the other ${kept === 1 ? "one was" : `${kept.toLocaleString()} were`} deleted. ${detail ?? summary}. Check the Trash before you ask ${client} again.`,
      trash: true,
    };
  }

  const nothing = (lead: string, text?: string) => ({
    title: nothingTitles[action],
    lead,
    text: text ? `${text} ${askAgain}` : askAgain,
    trash: false,
  });

  const unclear = (lead: string) => ({
    title: `Check ${name}${onMachine(finished)}`,
    lead,
    text: `${mayBePartDone[action]} Check ${action === "DeleteArchive" ? "the shared archive" : action === "EmptyTrash" || action === "Trash" ? "the Trash" : "the folder"} before you ask ${client} again.`,
    trash: action === "Discard" || action === "Trash" || action === "EmptyTrash",
  });

  return ActionOutcome.match(outcome, {
    Succeeded: ({ result }) => ({
      title: phaseTitle(finished, "Done"),
      lead: approved,
      text: describeDone(result, finished),
      trash:
        action === "Discard" ||
        action === "Trash" ||
        (result._tag === "WorktreeRemoved" && result.discardedFiles > 0),
    }),
    Skipped: ({ reason }) =>
      unchangedSince.includes(reason._tag)
        ? nothing(
            "The files changed since your review",
            `To protect the new work, ${where} stopped before changing anything.`,
          )
        : nothing(approved, `${describeOutcome(outcome).detail ?? ""}.`),
    MachineOffline: () => nothing(approved, `${where} went offline before it could start.`),
    Failed: ({ message }) => (action === "DeleteProject" ? nothing(message) : unclear(message)),
    Cancelled: () => unclear("This was cancelled"),
    Interrupted: () => unclear("FleetFrog lost contact partway"),
  });
}

const untouched = {
  UpdateService: () => "This request left the service unchanged",
  CleanPackageCache: () => "This request left the cache alone",
  CleanContainers: () => "This request deleted nothing from Docker",
  DeleteProject: () => "This request didn't delete the project",
  DeleteRecord: () => "This request didn't delete the problem",
  DeleteSession: () => "This request didn't delete the session",
  DeleteLibraryVersion: () => "This request didn't delete the version",
  Discard: (asked) => `Nothing changed in ${asked.name}${onMachine(asked)}`,
  DeleteLibraryComment: () => "This request didn't delete the comment",
  DeleteLibraryItem: () => "This request didn't delete the item",
  ClearRebuildable: () => "No build files were cleared",
  Trash: () => "This request didn't move the copy or delete its caches",
  DeleteCopy: (asked) => `${asked.name}${onMachine(asked)} is still there`,
  RemoveWorktree: (asked) => `The worktree ${asked.name}${onMachine(asked)} is still there`,
  DeleteArchive: () => "Nothing was deleted from the shared archive",
  EmptyTrash: () => "Nothing was deleted from the Trash",
  ChangeSettings: () => "This request hasn't changed any settings",
  EmptyTrashAutomatically: () => "The Trash setting hasn't changed",
  RemoveMachine: ({ name }) => `${name} is still in FleetFrog`,
  SyncToT3Code: () => "This request didn't change T3 Code",
  PublishSkills: () => "The changes are still in the draft",
} satisfies Record<Asked["action"], (asked: Asked) => string>;

export function shortPage(decided: Decided, now: number): ShortPage {
  const client = clientName(decided);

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
        lead: untouched[decided.action](decided),
        text: `You declined this ${dayAndTime(decided.decidedAt, now)}. ${startingSentence(client)} can see that.`,
        trash: false,
      };
    case "Expired":
      return {
        title: "This request expired",
        lead: untouched[decided.action](decided),
        text: `Requests last 24 hours. Ask ${client} again if you still want this.`,
        trash: false,
      };

    default: {
      const _exhaustive: never = decided;

      return _exhaustive;
    }
  }
}
