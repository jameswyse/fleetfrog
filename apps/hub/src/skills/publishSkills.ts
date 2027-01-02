import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { ActionChanged } from "@fleetfrog/protocol/dashboard/clientActions";

import { AuditLog } from "../activity/auditLog.ts";
import { sendToMachines } from "./machineSkills.ts";
import { skillsPublisher } from "./skillAccess.ts";
import { buildItem, refuse, setChecksum } from "./skillItem.ts";
import { checkSetSize, draftedItems, moveEdits } from "./skillSets.ts";
import {
  discardDraft,
  dropReplacedContents,
  lockSkills,
  readContents,
  readDraft,
  readPublished,
  rebaseDraft,
  saveVersion,
} from "./skillStorage.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type {
  ItemName,
  PublishSkills,
  RestoreSkills,
  SkillItem,
  SkillVersionContents,
} from "@fleetfrog/protocol/skills/skillSet";

const addVersion = Effect.fnUntraced(function* (
  owner: UserId,
  version: Omit<SkillVersionContents, "publishedAt" | "checksum">,
) {
  const { number, items, restoredFrom, requestedBy } = version;

  const sql = yield* SqlClient.SqlClient;
  yield* checkSetSize(items);
  const saved = yield* saveVersion(owner, { ...version, checksum: setChecksum(items) });

  yield* AuditLog.use((audit) =>
    audit.recordForOwner({
      owner,
      by: { grant: null },
      event: { _tag: "SkillsPublished" },
      detail: {
        version: number,
        ...(restoredFrom !== null && { restoredFrom }),
        ...(requestedBy !== null && { askedBy: requestedBy }),
      },
    }),
  );

  yield* sql.afterCommit(sendToMachines(owner));

  return saved;
});

export const publishDraft = Effect.fnUntraced(function* (
  owner: UserId,
  { after, changes }: PublishSkills,
  requestedBy: string | null,
) {
  yield* lockSkills(owner);

  const published = yield* readPublished(owner);
  const draft = yield* readDraft(owner);
  const wanted = new Map(changes.map(({ name, checksum }) => [name, checksum]));

  const chosen = draft.filter(
    ({ name, item }) => wanted.has(name) && wanted.get(name) === (item?.checksum ?? null),
  );

  if ((published?.number ?? null) !== after || chosen.length !== changes.length) {
    return yield* new ActionChanged();
  }

  const changed = chosen.map(({ name }) => name);
  yield* discardDraft(owner, changed);

  return yield* addVersion(owner, {
    number: (after ?? 0) + 1,
    items: draftedItems(published?.items ?? [], chosen),
    changed,
    restoredFrom: null,
    requestedBy,
  });
});

export const publishSkills = Effect.fn("Skills.publish")(function* (input: PublishSkills) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const { owner } = yield* skillsPublisher;

      return yield* publishDraft(owner, input, null);
    }),
  );
});

const itemNamed = (items: readonly SkillItem[], name: ItemName) =>
  items.find((item) => item.name === name) ?? null;

const keepDraft = Effect.fnUntraced(function* (
  owner: UserId,
  before: readonly SkillItem[],
  after: readonly SkillItem[],
) {
  for (const { name, item } of yield* readDraft(owner)) {
    const was = itemNamed(before, name);
    const now = itemNamed(after, name);

    const moved =
      item && was && now && JSON.stringify(item.source) === JSON.stringify(was.source)
        ? yield* buildItem(moveEdits(was, item, now), ({ checksum }) =>
            readContents(owner, checksum),
          ).pipe(Effect.catchTag("InvalidAction", () => Effect.succeed(item)))
        : item;

    yield* (moved?.checksum ?? null) === (now?.checksum ?? null)
      ? discardDraft(owner, [name])
      : rebaseDraft(owner, { name, item: moved });
    yield* dropReplacedContents(owner, item);
  }
});

export const restoreSkills = Effect.fn("Skills.restore")(function* ({
  after,
  version,
}: RestoreSkills) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const { owner } = yield* skillsPublisher;
      yield* lockSkills(owner);

      const published = yield* readPublished(owner);

      if (!published || published.number !== after) {
        return yield* new ActionChanged();
      }

      const earlier = yield* readPublished(owner, version);

      if (!earlier) {
        return yield* refuse(`There's no version ${version}.`);
      }

      if (earlier.checksum === published.checksum) {
        return yield* refuse(`Version ${version} has the same files as the current version.`);
      }

      const names = new Set([...published.items, ...earlier.items].map(({ name }) => name));

      const changed = [...names].filter(
        (name) =>
          itemNamed(published.items, name)?.checksum !== itemNamed(earlier.items, name)?.checksum,
      );

      yield* keepDraft(owner, published.items, earlier.items);

      return yield* addVersion(owner, {
        number: after + 1,
        items: earlier.items,
        changed,
        restoredFrom: version,
        requestedBy: null,
      });
    }),
  );
});
