import { Effect } from "effect";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";

import { installation } from "../client/testInstallation.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { DraftEdit } from "@fleetfrog/protocol/skills/skillSet";

export const entry = (name: string, body = "Water the trees.") =>
  `---\nname: ${name}\ndescription: How to ${name}.\n---\n\n${body}\n`;

export const write = (files: Record<string, string>, executable?: string): DraftEdit => ({
  _tag: "ChangeFiles",
  write: Object.entries(files).map(([path, text]) => ({
    path,
    contents: new TextEncoder().encode(text),
    ...(path === executable && { executable: true }),
  })),
  remove: [],
});

export const skillsFor = (client: Client) => {
  const read = client("ReadSkills", {});

  const current = Effect.fnUntraced(function* (name: string) {
    const { published, draft } = yield* read;
    const change = draft.find((each) => each.name === name);

    return change ? change.item : (published?.items.find((item) => item.name === name) ?? null);
  });

  const edit = Effect.fnUntraced(function* (name: string, change: DraftEdit) {
    const checksum = (yield* current(name))?.checksum ?? null;

    return yield* client("EditSkillsDraft", { name, checksum, edit: change });
  });

  const publish = Effect.fnUntraced(function* (...names: readonly string[]) {
    const { published, draft } = yield* read;

    const [first, ...others] = draft
      .filter(({ name }) => names.length === 0 || names.includes(name))
      .map(({ name, item }) => ({ name, checksum: item?.checksum ?? null }));

    if (!first) {
      return yield* Effect.die("The draft has nothing to publish.");
    }

    return yield* client("PublishSkills", {
      after: published?.number ?? null,
      changes: [first, ...others],
    });
  });

  const text = Effect.fnUntraced(function* (name: string, path: string) {
    const file = (yield* current(name))?.files.find((each) => each.path === path);

    return file
      ? new TextDecoder().decode(yield* client("ReadSkillFile", { checksum: file.checksum }))
      : null;
  });

  return { client, read, edit, publish, text };
};

export const skillsInstallation = Effect.gen(function* () {
  const hub = yield* installation;
  const cookie = yield* hub.signIn("owner", "user");
  const owner = yield* makeClient({ url: hub.url, headers: { cookie } });
  const grant = yield* hub.grant(cookie, "read");

  const allow = Effect.fnUntraced(function* (skillsEdit: boolean) {
    const found = (yield* owner("ListGrants", {})).find(({ id }) => id === grant.id);

    yield* owner("Update", {
      id: grant.id,
      revision: found?.revision ?? 0,
      label: "Workshop",
      historyRead: false,
      projects: "all",
      skillsEdit,
    });
  });

  return { hub, cookie, grant, allow, mine: skillsFor(owner), agent: skillsFor(grant.client) };
});
