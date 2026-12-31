import { plural } from "#/ui/plural.ts";
import { quotedPermission } from "@fleetfrog/protocol/domain/agentSettings";

import type {
  PlannedT3Change,
  PlannedT3Project,
  T3ChangeNotMade,
  T3MachineProblem,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import type { T3Project } from "@fleetfrog/protocol/domain/t3Projects";

export const syncToT3Code = "Sync to T3 Code";

export const list = new Intl.ListFormat("en-AU", { type: "conjunction" });

export const machineProblems = {
  NotAllowed: quotedPermission("t3-projects") + " is turned off.",
  NotInstalled: "T3 Code isn't installed.",
  NotRunning: "T3 Code isn't running. Open it, then check again.",
  NoLocalAddress: "The agent can't find T3 Code's address. Restart T3 Code, then check again.",
  Unrecognised: "This version of T3 Code doesn't work with this agent. Update both.",
  TooLarge: "T3 Code has more threads than the agent can read.",
  TooSlow: "T3 Code took too long to answer.",
  Failed: "T3 Code didn't answer properly. Restart it, then check again.",
  Offline: "Offline.",
  OldAgent: "Update the FleetFrog agent.",
  NoAnswer: "The agent didn't answer.",
} satisfies Record<T3MachineProblem, string>;

export function describeNotMade(reason: T3ChangeNotMade) {
  switch (reason._tag) {
    case "ProjectChanged":
      return "It changed in T3 Code in the meantime.";
    case "FolderUnavailable":
      return `The agent can't open ${reason.path}.`;
    case "InvalidPicture":
      return "T3 Code can't use its picture. Choose another icon.";
    case "PictureNotSaved":
      return "The agent couldn't save its picture.";
    case "Refused":
      return reason.detail ? `T3 Code refused it: ${reason.detail}` : "T3 Code refused it.";
    case "Unfinished":
      return "It has an unfinished thread.";
    case "NotReached":
      return "The sync stopped before this was confirmed.";

    default: {
      const exhaustive: never = reason;

      return exhaustive;
    }
  }
}

export function describeOwnSettings(ownSettings: T3Project["ownSettings"]) {
  if (ownSettings === null) {
    return "It may have its own settings.";
  }

  const { scripts, defaultModel, newThreads, others } = ownSettings;

  const own = [
    scripts.length > 0 &&
      (scripts.length === 1 ? "script" : "scripts") +
        " " +
        list.format(scripts.map((script) => `“${script}”`)),
    defaultModel && "default model",
    newThreads && "new thread settings",
    others > 0 && plural(others, "other setting"),
  ].filter((part) => part !== false);

  return own.length > 0 ? `It has its own ${list.format(own)}.` : null;
}

function inOneSentence(parts: readonly string[]) {
  const sentence = list.format(parts);

  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

export function describeUpdate({
  renamedFrom,
  icon,
  folders,
  restores,
}: Extract<PlannedT3Change, { _tag: "Update" }>) {
  const parts = [
    restores && "unarchive",
    renamedFrom !== null && `rename from “${renamedFrom}”`,
    icon && "change icon",
    folders.length > 0 && `add ${plural(folders.length, "folder")}`,
  ].filter((part) => part !== false);

  return inOneSentence(parts);
}

export function summarise(
  { machines }: PlannedT3Project,
  machineName: (machineId: string) => string,
) {
  const on = (matches: (change: PlannedT3Change) => boolean) => {
    const names = machines.flatMap(({ machineId, changes }) =>
      changes.some(matches) ? machineName(machineId) : [],
    );

    return names.length > 2 ? `${names.length} machines` : list.format(names);
  };

  const line = (text: string, matches: (change: PlannedT3Change) => boolean) => {
    const names = on(matches);

    return names && `${text} ${names}`;
  };

  const updates = machines.flatMap(({ changes }) =>
    changes.filter((change) => change._tag === "Update"),
  );

  const kinds = [
    updates.some(({ restores }) => restores) && "unarchive",
    updates.some(({ renamedFrom }) => renamedFrom !== null) && "rename",
    updates.some(({ icon }) => icon) && "change icon",
    updates.some(({ folders }) => folders.length > 0) && "add folders",
  ].filter((kind) => kind !== false);

  const update = kinds.length < 3 ? inOneSentence(kinds) : "Update";

  const leftovers = machines.flatMap(({ changes }) =>
    changes.filter((change) => change._tag === "Archive"),
  );

  const waiting = leftovers.filter(({ unfinished }) => unfinished).length;
  const archived = leftovers.length - waiting;

  return [
    line("Add to", ({ _tag }) => _tag === "Add"),
    line(`${update} on`, ({ _tag }) => _tag === "Update"),
    archived > 0 && `Archive ${plural(archived, "old project")}`,
    waiting > 0 && `${plural(waiting, "old project")} must wait`,
    line("Can't add to", ({ _tag }) => _tag === "FolderTaken"),
  ]
    .filter((part) => part !== false && part !== "")
    .join(" · ");
}
