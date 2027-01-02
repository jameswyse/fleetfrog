import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { ActionChanged } from "@fleetfrog/protocol/dashboard/clientActions";
import { planUpdate } from "@fleetfrog/protocol/skills/skillUpdate";

import { requireOwner } from "../../client/clientAuthenticationLive.ts";
import { skillsPublisher } from "../skillAccess.ts";
import { buildItem, refuse } from "../skillItem.ts";
import { checkSetSize, draftedItems } from "../skillSets.ts";
import {
  discardDraft,
  dropReplacedContents,
  keepContents,
  lockSkills,
  readContents,
  readDraft,
  readPublished,
  saveDraft,
} from "../skillStorage.ts";
import { readUpdate } from "./sourceChecks.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ItemName, SkillFile } from "@fleetfrog/protocol/skills/skillSet";
import type { ApplySkillUpdate } from "@fleetfrog/protocol/skills/skillUpdate";

const reviewed = Effect.fnUntraced(function* (owner: UserId, name: ItemName) {
  const published = (yield* readPublished(owner))?.items ?? [];
  const draft = yield* readDraft(owner);
  const original = published.find((item) => item.name === name) ?? null;
  const change = draft.find((each) => each.name === name);
  const current = change ? change.item : original;

  if (!current?.source) {
    return yield* refuse(`${name} has no update to review.`);
  }

  const { base, update } = yield* readUpdate(owner, { ...current, source: current.source });

  return base && update
    ? { published, draft, original, change, current, base, update }
    : yield* refuse(`${name} has no update to review.`);
});

export const readSkillUpdate = Effect.fn("Skills.readUpdate")(function* (name: ItemName) {
  const { owner } = yield* requireOwner;
  const { current, base, update } = yield* reviewed(owner, name);

  return { current, base, update };
});

export const applySkillUpdate = Effect.fn("Skills.applyUpdate")(function* ({
  name,
  checksum,
  commit,
  choices,
}: ApplySkillUpdate) {
  const sql = yield* SqlClient.SqlClient;
  const { owner } = yield* skillsPublisher;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* lockSkills(owner);

      const { published, draft, original, change, current, base, update } = yield* reviewed(
        owner,
        name,
      ).pipe(Effect.catchTag("InvalidAction", () => new ActionChanged()));

      if (current.checksum !== checksum || update.source?.commit !== commit) {
        return yield* new ActionChanged();
      }

      const { files: settled, conflicts } = planUpdate(base, current, update);
      const files: SkillFile[] = [...settled];

      for (const { path, mine, theirs, executable } of conflicts) {
        const choice = choices.find((each) => each.path === path);

        if (!choice) {
          return yield* refuse(`Choose what to keep for ${path}.`);
        }

        if ("take" in choice) {
          const kept = { mine, theirs }[choice.take];

          files.push(...(kept ? [{ ...kept, executable: executable ?? kept.executable }] : []));
          continue;
        }

        if (executable === null) {
          return yield* refuse(
            `Keep your copy of ${path} or take the repository’s. Only one of them can run, so they can’t be combined.`,
          );
        }

        files.push({ path, ...(yield* keepContents(owner, choice.contents)), executable });
      }

      const item = yield* buildItem({ name, source: update.source, files }, (file) =>
        readContents(owner, file.checksum),
      );

      if (item.checksum === original?.checksum) {
        yield* discardDraft(owner, [name]);
      } else {
        const next = { name, item, editedBy: change?.editedBy ?? null };

        yield* checkSetSize(
          draftedItems(published, [...draft.filter((each) => each.name !== name), next]),
        );
        yield* saveDraft(owner, next);
      }

      yield* dropReplacedContents(owner, change?.item ?? null);

      return { checksum: item.checksum };
    }),
  );
});
