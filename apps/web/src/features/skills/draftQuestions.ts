import { Schema } from "effect";

import type { ItemName, SkillItem } from "@fleetfrog/protocol/skills/skillSet";

export const Loss = Schema.Literals(["nothing", "edits", "everything"]);
export type Loss = typeof Loss.Type;

export const lossOf = (
  published: SkillItem | null,
  change: { readonly item: SkillItem | null } | null,
): Loss => {
  if (published === null) {
    return "everything";
  }

  return change?.item ? "edits" : "nothing";
};

export function fileLossOf(published: SkillItem | null, item: SkillItem, path: string): Loss {
  const checksumIn = (each: SkillItem | null) =>
    each?.files.find((file) => file.path === path)?.checksum;

  if (checksumIn(published) === undefined) {
    return "everything";
  }

  return checksumIn(published) === checksumIn(item) ? "nothing" : "edits";
}

const neverPublished = (subject: string) =>
  `${subject} has never been published, so it’s deleted now. You can’t get it back.`;

const editsDeleted = (subject: string) =>
  `Your unpublished edits to ${subject} are deleted now, and you can’t get them back.`;

const onceRemoved =
  "Once you publish, machines that allow skills delete their copy, unless it was edited there.";

export const updateIn = (
  published: SkillItem | null,
  change: { readonly item: SkillItem | null } | null,
) => {
  const drafted = change?.item?.source;

  return drafted && published?.source && drafted.commit !== published.source.commit
    ? drafted.repository
    : null;
};

const updateLost = (repository: string | null) =>
  repository === null
    ? ""
    : ` That includes the update from ${repository}, which you can add again.`;

export const discardQuestion = (name: ItemName, loss: Loss, update: string | null = null) =>
  loss === "nothing"
    ? {
        title: `Keep ${name} in the set?`,
        body: "It’s no longer removed in the draft. Other draft changes stay.",
        cancel: "Cancel",
        confirm: "Keep in the set",
      }
    : {
        title: loss === "everything" ? `Discard ${name}?` : `Discard the draft changes to ${name}?`,
        body:
          loss === "everything"
            ? `${neverPublished(name)} Other draft changes stay.`
            : `${editsDeleted(name)}${updateLost(update)} The published version stays, and so do other draft changes.`,
        cancel: "Keep changes",
        confirm: "Discard changes",
      };

export const removeQuestion = (name: ItemName, loss: Loss) => ({
  title: `Remove ${name} from the set?`,
  body: {
    nothing: `It’s removed in the draft. ${onceRemoved}`,
    edits: `${editsDeleted(name)} ${onceRemoved}`,
    everything: neverPublished(name),
  }[loss],
  cancel: "Cancel",
  confirm: "Remove from the set",
});

export const removeFileQuestion = (name: ItemName, path: string, loss: Loss) => ({
  title: `Remove ${path} from ${name}?`,
  body: {
    nothing: "It’s removed in the draft. Machines keep the file until you publish.",
    edits: `${editsDeleted("this file")} Machines keep the published file until you publish.`,
    everything: neverPublished("This file"),
  }[loss],
  cancel: "Cancel",
  confirm: "Remove file",
});
