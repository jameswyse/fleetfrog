import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { DateTime, Effect, Latch, Layer, Queue, Ref, Schema, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { RpcClient } from "effect/rpc";
import { TestClock } from "effect/testing";
import { Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import { AppRoute, routing } from "#/app/routes.ts";
import { connection, makeOwnerClient, OwnerClient } from "#/rpc/OwnerClient.ts";
import { besideToasts } from "#/ui/testToasts.ts";
import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { ClientRpcs, type Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  FindRepositorySkills,
  ImportSkills,
  type RepositorySkills,
} from "@fleetfrog/protocol/skills/skillImport";
import {
  DraftEdit,
  EditDraft,
  isInstructionFile,
  PublishSkills,
  RestoreSkills,
  SkillFile as SavedFile,
  SkillVersion,
  type DraftChange,
  type ItemName,
  type SkillFile,
  type SkillItem,
  type SkillSet,
  type SkillSource,
  type SkillVersionContents,
} from "@fleetfrog/protocol/skills/skillSet";
import {
  ApplySkillUpdate,
  planUpdate,
  ReadSkillUpdate,
  type SkillSources,
} from "@fleetfrog/protocol/skills/skillUpdate";

import { fleet, live, machine, unconfirmedHub } from "../fleet/testFleet.ts";
import { SkillsPage, SkillsPageRoute } from "./SkillsPage.ts";

import type { RequestId } from "effect/rpc/RpcMessage";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { SkillInsight } from "@fleetfrog/protocol/domain/insights";
import type { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";

const request = <const Name extends string, Payload extends Schema.Top>(
  tag: Name,
  payload: Payload,
) => Schema.Struct({ tag: Schema.tag(tag), payload: Schema.toType(payload) });

const Request = Schema.Union([
  request("ReadSkills", Schema.Struct({})),
  request("ReadMachineSkills", Schema.Struct({})),
  request("SkillInsights", Schema.Struct({ preset: Schema.Literal("month") })),
  request("ReadSkillVersion", Schema.Struct({ version: SkillVersion.fields.number })),
  request("ReadSkillFile", Schema.Struct({ checksum: SavedFile.fields.checksum })),
  request("EditSkillsDraft", EditDraft),
  request("PublishSkills", PublishSkills),
  request("RestoreSkills", RestoreSkills),
  request("FindRepositorySkills", FindRepositorySkills),
  request("ImportSkills", ImportSkills),
  request("ReadSkillSources", Schema.Struct({})),
  request("CheckSkillSources", Schema.Struct({})),
  request("ReadSkillUpdate", ReadSkillUpdate),
  request("ApplySkillUpdate", ApplySkillUpdate),
]).pipe(Schema.toTaggedUnion("tag"));
type Request = typeof Request.Type;

const readRequest = Schema.decodeUnknownSync(Request);

type Tag = Request["tag"];
type Refusal = ActionChanged | Denied | InvalidAction | StorageUnavailable;

export const at = DateTime.makeUnsafe("2026-09-01T00:00:00Z");

const contents = new Map<string, Uint8Array>();
const digest = (value: unknown) => bytesToHex(sha256(utf8ToBytes(JSON.stringify(value))));

const keep = (path: string, bytes: Uint8Array, executable: boolean): SkillFile => {
  const checksum = bytesToHex(sha256(bytes));
  contents.set(checksum, bytes);

  return { path, checksum, size: bytes.byteLength, executable };
};

export const skillFile = (path: string, text: string, { executable = false } = {}) =>
  keep(path, utf8ToBytes(text), executable);

export const binaryFile = (path: string, bytes: readonly number[], { executable = false } = {}) =>
  keep(path, Uint8Array.from(bytes), executable);

const itemWith = (
  { name, description, source }: Pick<SkillItem, "name" | "description" | "source">,
  files: readonly SkillFile[],
): SkillItem => {
  const [first, ...others] = files.toSorted((a, b) => a.path.localeCompare(b.path));

  if (first === undefined) {
    throw new Error(`${name} needs a file`);
  }

  return {
    name,
    description,
    source,
    files: [first, ...others],
    checksum: digest([name, source, files.map((file) => Object.values(file))]),
  };
};

export const skillText = (name: string, body = "Follow the steps.") =>
  `---\nname: ${name}\ndescription: How to ${name}.\n---\n\n# ${name}\n\n${body}\n`;

export const skillItem = (
  name: ItemName,
  files: readonly SkillFile[] = [skillFile("SKILL.md", skillText(name))],
  source: SkillSource | null = null,
) => itemWith({ name, description: `How to ${name}.`, source }, files);

export const instructions = (name: "AGENTS.md" | "CLAUDE.md", text: string) =>
  itemWith({ name, description: null, source: null }, [skillFile(name, text)]);

export const orchardSkills: SkillSource = {
  repository: "example/orchard-skills",
  path: "skills/graft",
  ref: "main",
  commit: "c".repeat(40),
};

export const draftOf = (
  name: ItemName,
  item: SkillItem | null,
  editedBy: string | null = null,
): DraftChange => ({ name, item, editedAt: at, editedBy });

export const versionOf = (
  number: number,
  items: readonly SkillItem[],
  changed: readonly ItemName[] = items.map(({ name }) => name),
  notes: Partial<Pick<SkillVersionContents, "restoredFrom" | "requestedBy">> = {},
): SkillVersionContents => ({
  number,
  checksum: digest(items.map(({ checksum }) => checksum)),
  publishedAt: at,
  changed,
  restoredFrom: null,
  requestedBy: null,
  items,
  ...notes,
});

export const setOf = (
  contentsByVersion: readonly SkillVersionContents[],
  draft: readonly DraftChange[] = [],
): SkillSet => ({
  published: contentsByVersion[0] ?? null,
  draft,
  versions: contentsByVersion.map(({ items: _, ...version }) => version),
  requests: [],
});

export const loadsOf = (skill: string, loads: number): SkillInsight => ({
  skill,
  loads,
  conversations: loads,
  measured: 0,
  additions: 0,
  addedCharacters: 0,
  average: null,
  characters: null,
  first: null,
  latest: null,
  minimum: null,
  repeats: 0,
  compacted: 0,
  unknown: 0,
  example: null,
  sources: [],
});

export const fern: Machine = {
  ...machine,
  id: MachineId.make("11111111-0000-4000-8000-000000000000"),
  customName: "Fern",
  allowsSkills: true,
};

const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: SkillsPageRoute } });

const Page = Html.component({
  name: "TestSkillsPage",
  props: Schema.Struct({ route: SkillsPageRoute }),
  model: SkillsPageRoute,
  message: Message,
}).make({
  init: ($) => $.set($.props.route),
  update: { ChangedRoute: ($, { route }) => $.set(route) },
  subscriptions: ({ model }) => [
    Router.subscription(SkillsPageRoute, model, (route) => Message.ChangedRoute({ route })),
  ],
  view: (h, route) =>
    besideToasts(h, SkillsPage(h, { props: { owner: "gardener", route, admin: true } })),
});

const filesAfter = (
  current: SkillItem | null,
  { write, remove }: Extract<DraftEdit, { readonly _tag: "ChangeFiles" }>,
) => {
  const files = new Map<string, SkillFile>(current?.files.map((file) => [file.path, file]));

  for (const path of remove) {
    files.delete(path);
  }

  for (const { path, contents: bytes, executable } of write) {
    files.set(path, keep(path, bytes, executable ?? files.get(path)?.executable ?? false));
  }

  return [...files.values()];
};

const currentItem = ({ published, draft }: SkillSet, name: ItemName) => {
  const change = draft.find((each) => each.name === name);

  return (change ? change.item : published?.items.find((item) => item.name === name)) ?? null;
};

export function editedSet(set: SkillSet, { name, edit }: Pick<EditDraft, "name" | "edit">) {
  const original = set.published?.items.find((item) => item.name === name) ?? null;
  const current = currentItem(set, name);
  const others = set.draft.filter((change) => change.name !== name);

  const description = isInstructionFile(name) ? null : `How to ${name}.`;
  const written = { name, description, source: null, ...current };

  const next = DraftEdit.match(edit, {
    DiscardChange: () => original,
    RemoveItem: () => null,
    ChangeFiles: (change) => itemWith(written, filesAfter(current, change)),
  });

  return {
    ...set,
    draft: next?.checksum === original?.checksum ? others : [...others, draftOf(name, next)],
  };
}

interface Options {
  readonly earlier?: readonly SkillVersionContents[];
  readonly loads?: readonly SkillInsight[];
  readonly machines?: readonly Machine[];
  readonly neighbours?: readonly Machine[];
  readonly refused?: ReadonlyArray<readonly [Tag, Refusal]>;
  readonly holding?: Tag;
  readonly repositories?: readonly RepositorySkills[];
  readonly updates?: readonly SourceUpdate[];
  readonly arriving?: readonly SourceUpdate[];
  readonly unchecked?: ReadonlyArray<readonly [ItemName, string]>;
}

interface SourceUpdate {
  readonly base: SkillItem;
  readonly update: SkillItem;
}

export const openSkills = Effect.fnUntraced(function* (
  route: SkillsPageRoute,
  initial: SkillSet,
  {
    earlier = [],
    loads = [],
    machines = [fern],
    neighbours = [],
    refused = [],
    holding,
    repositories = [],
    updates = [],
    arriving = [],
    unchecked = [],
  }: Options = {},
) {
  const set = yield* Ref.make(initial);
  const refusals = new Map<Tag, Refusal>(refused);
  const edits: EditDraft[] = [];
  const publishes: PublishSkills[] = [];
  const restores: RestoreSkills[] = [];
  const finds: FindRepositorySkills[] = [];
  const imports: ImportSkills[] = [];
  const applied: ApplySkillUpdate[] = [];
  const pending = new Map(updates.map((each) => [each.update.name, each]));
  const failures = new Map(unchecked);
  let checks = 0;

  const sourcesOf = (current: SkillSet): SkillSources => ({
    sources: [
      ...new Set([...(current.published?.items ?? []), ...current.draft].map(({ name }) => name)),
    ].flatMap((name) => {
      const item = currentItem(current, name);
      const newer = pending.get(name)?.update.source?.commit;

      return item?.source
        ? [
            {
              name,
              source: item.source,
              checkedAt: at,
              failure: failures.get(name) ?? null,
              update: newer !== undefined && newer !== item.source.commit ? newer : null,
            },
          ]
        : [];
    }),
  });

  const updateFor = (current: SkillSet, name: ItemName) => {
    const item = currentItem(current, name);
    const found = pending.get(name);

    return item?.source && found && found.update.source?.commit !== item.source.commit
      ? Effect.succeed({ current: item, ...found })
      : Effect.fail(new InvalidAction({ reason: `${name} has no update to review.` }));
  };

  const filesRead: string[] = [];
  yield* TestClock.setTime(DateTime.toEpochMillis(at));
  const answering = yield* Latch.make(holding === undefined);

  let held: { readonly tag: Tag; readonly after: Tag | undefined } | null = holding
    ? { tag: holding, after: undefined }
    : null;

  const publish = (items: readonly SkillItem[], names: readonly ItemName[], from: number | null) =>
    Ref.modify(set, (current) => {
      const number = (current.published?.number ?? 0) + 1;
      const contentsOfVersion = versionOf(number, items, names, { restoredFrom: from });
      const { items: _, ...version } = contentsOfVersion;

      return [
        version,
        {
          published: contentsOfVersion,
          draft: current.draft.filter(({ name }) => !names.includes(name)),
          versions: [version, ...current.versions],
          requests: current.requests,
        },
      ] as const;
    });

  const versionAt = (number: number) =>
    Effect.flatMap(Ref.get(set), ({ published }) => {
      const found = [published, ...earlier].find((each) => each?.number === number);

      return found
        ? Effect.succeed(found)
        : Effect.fail(new InvalidAction({ reason: `There’s no version ${number}.` }));
    });

  const record = (asked: Request) => {
    if (asked.tag === "EditSkillsDraft") {
      edits.push(asked.payload);
    } else if (asked.tag === "PublishSkills") {
      publishes.push(asked.payload);
    } else if (asked.tag === "RestoreSkills") {
      restores.push(asked.payload);
    } else if (asked.tag === "ReadSkillFile") {
      filesRead.push(asked.payload.checksum);
    } else if (asked.tag === "FindRepositorySkills") {
      finds.push(asked.payload);
    } else if (asked.tag === "ImportSkills") {
      imports.push(asked.payload);
    } else if (asked.tag === "ApplySkillUpdate") {
      applied.push(asked.payload);
    } else if (asked.tag === "CheckSkillSources") {
      checks += 1;
    }
  };

  const answer = Effect.fnUntraced(function* (asked: Request) {
    const refusal = refusals.get(asked.tag);

    if (refusal) {
      return yield* refusal;
    }

    const current = yield* Ref.get(set);

    switch (asked.tag) {
      case "ReadSkills":
        return current;
      case "ReadMachineSkills":
        return { machines: machines.map(({ id }) => id), reports: [] };
      case "SkillInsights":
        return loads;
      case "ReadSkillVersion":
        return yield* versionAt(asked.payload.version);

      case "ReadSkillFile": {
        const bytes = contents.get(asked.payload.checksum);

        return bytes ?? (yield* new InvalidAction({ reason: "No skill has this file." }));
      }

      case "EditSkillsDraft": {
        const { name, checksum } = asked.payload;

        if ((currentItem(current, name)?.checksum ?? null) !== checksum) {
          return yield* new ActionChanged();
        }

        const next = editedSet(current, asked.payload);
        yield* Ref.set(set, next);

        return { checksum: currentItem(next, name)?.checksum ?? null };
      }

      case "PublishSkills": {
        const { after, changes } = asked.payload;

        const isSeen = changes.every(({ name, checksum }) =>
          current.draft.some(
            (each) => each.name === name && (each.item?.checksum ?? null) === checksum,
          ),
        );

        if (!isSeen || after !== (current.published?.number ?? null)) {
          return yield* new ActionChanged();
        }

        const names = changes.map(({ name }) => name);
        const kept = (current.published?.items ?? []).filter(({ name }) => !names.includes(name));

        const added = current.draft.flatMap(({ name, item }) =>
          item && names.includes(name) ? [item] : [],
        );

        return yield* publish([...kept, ...added], names, null);
      }

      case "RestoreSkills": {
        const { after, version } = asked.payload;

        if (after !== current.published?.number) {
          return yield* new ActionChanged();
        }

        const { items, changed } = yield* versionAt(version);

        return yield* publish(items, changed, version);
      }

      case "FindRepositorySkills": {
        const { repository, ref } = asked.payload;

        const found = repositories.find(
          (each) =>
            each.repository === repository.toLowerCase() && (ref === undefined || each.ref === ref),
        );

        return (
          found ??
          (yield* new InvalidAction({
            reason: `GitHub has no public repository called ${repository}.`,
          }))
        );
      }

      case "ImportSkills": {
        const { repository, ref, commit, paths } = asked.payload;
        const found = repositories.find((each) => each.commit === commit)?.skills ?? [];

        const items = paths.flatMap((path) => {
          const skill = found.find((each) => each.path === path);

          return skill
            ? [
                itemWith(
                  {
                    name: skill.name,
                    description: skill.description,
                    source: { repository, path, ref, commit },
                  },
                  [skillFile("SKILL.md", skillText(skill.name))],
                ),
              ]
            : [];
        });

        yield* Ref.set(set, {
          ...current,
          draft: [...current.draft, ...items.map((item) => draftOf(item.name, item))],
        });

        return { imported: items.map(({ name }) => name) };
      }

      case "ReadSkillSources":
        return sourcesOf(current);

      case "CheckSkillSources": {
        for (const each of arriving) {
          pending.set(each.update.name, each);
        }

        return sourcesOf(current);
      }

      case "ReadSkillUpdate":
        return yield* updateFor(current, asked.payload.name);

      case "ApplySkillUpdate": {
        const { name, checksum, commit, choices } = asked.payload;

        const found = yield* Effect.catchTag(updateFor(current, name), "InvalidAction", () =>
          Effect.fail(new ActionChanged()),
        );

        if (found.current.checksum !== checksum || found.update.source?.commit !== commit) {
          return yield* new ActionChanged();
        }

        const { files, conflicts } = planUpdate(found.base, found.current, found.update);

        const chosen: SkillFile[] = [];

        for (const { path, mine, theirs, executable } of conflicts) {
          const choice = choices.find((each) => each.path === path);

          if (choice === undefined) {
            return yield* new InvalidAction({ reason: `Choose what to keep for ${path}.` });
          }

          if ("take" in choice) {
            const kept = { mine, theirs }[choice.take];

            chosen.push(...(kept ? [{ ...kept, executable: executable ?? kept.executable }] : []));
          } else if (executable === null) {
            return yield* new InvalidAction({
              reason: `Keep your copy of ${path} or take the repository’s. Only one of them can run, so they can’t be combined.`,
            });
          } else {
            chosen.push(keep(path, choice.contents, executable));
          }
        }

        const item = itemWith(found.update, [...files, ...chosen]);

        yield* Ref.set(set, {
          ...current,
          draft: [...current.draft.filter((each) => each.name !== name), draftOf(name, item)],
        });

        return { checksum: item.checksum };
      }

      default: {
        const _exhaustive: never = asked;

        return _exhaustive;
      }
    }
  });

  const ownerClient = Layer.effect(
    OwnerClient,
    Effect.gen(function* () {
      const received = yield* Queue.unbounded<{
        readonly id: RequestId;
        readonly asked: Request;
      }>();

      const { client, write } = yield* RpcClient.makeNoSerialization(ClientRpcs, {
        flatten: true,
        onFromClient: ({ message }) =>
          message._tag === "Request"
            ? Queue.offer(received, { id: message.id, asked: readRequest(message) })
            : Effect.void,
      });

      yield* Queue.take(received).pipe(
        Effect.tap(({ id, asked }) => {
          record(asked);

          const waits = held?.tag === asked.tag && held.after === undefined;

          return (waits ? answering.await : Effect.void).pipe(
            Effect.andThen(Effect.exit(answer(asked))),
            Effect.tap(() => {
              if (held?.after === asked.tag) {
                held = { tag: held.tag, after: undefined };
              }

              return Effect.void;
            }),
            Effect.flatMap((exit) => write({ _tag: "Exit", clientId: 0, requestId: id, exit })),
            Effect.forkScoped,
          );
        }),
        Effect.forever,
        Effect.forkScoped,
      );

      return yield* makeOwnerClient(() => Effect.succeed(connection(client, Effect.void)));
    }),
  );

  const history = Router.memoryHistory(AppRoute.print(route));

  const context = yield* Layer.build(
    Layer.mergeAll(ownerClient, Reactivity.layer, Router.memory({ ...routing, history })).pipe(
      Layer.provideMerge(
        unconfirmedHub(
          Stream.concat(
            Stream.make(live({ ...fleet, machines: [...machines, ...neighbours] })),
            Stream.never,
          ),
        ),
      ),
    ),
  );

  const play = yield* HtmlPlay.make(Page, { route }).pipe(Effect.provide(context));
  const router = yield* Router.Router.pipe(Effect.provide(context));
  const settle = TestHost.settle.pipe(Effect.provide(context));
  const visit = (href: string) => router.navigate(href).pipe(Effect.andThen(settle));
  yield* settle;

  const change = (next: (current: SkillSet) => SkillSet) =>
    Ref.update(set, next).pipe(
      Effect.andThen(Reactivity.invalidate(["skills"]).pipe(Effect.provide(context))),
      Effect.andThen(settle),
    );

  return {
    play,
    settle,
    visit,
    change,
    arrive: (update: SourceUpdate) =>
      Effect.sync(() => pending.set(update.update.name, update)).pipe(
        Effect.andThen(Reactivity.invalidate(["skills"]).pipe(Effect.provide(context))),
        Effect.andThen(settle),
      ),
    edits,
    publishes,
    restores,
    finds,
    imports,
    applied,
    checks: () => checks,
    filesRead,
    follow: (name: string | RegExp) =>
      visit(String(play.root.get(HtmlLocator.role("link", { name })).attrs?.href)),
    back: Effect.andThen(
      Effect.sync(() => history.go(-1)),
      settle,
    ),
    address: () => history.entries()[history.index()],
    draft: Effect.map(Ref.get(set), ({ draft }) => draft),
    current: Ref.get(set),
    refuse: (tag: Tag, refusal: Refusal) => refusals.set(tag, refusal),
    accept: (tag: Tag) => refusals.delete(tag),
    hold: (tag: Tag, after?: Tag) =>
      Effect.tap(answering.close, () =>
        Effect.sync(() => {
          held = { tag, after };
        }),
      ),
    release: Effect.andThen(answering.open, settle),
  };
});
