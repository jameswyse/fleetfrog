import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

import { Redacted, Schema } from "effect";

import { inheritedEnvironment } from "../../tools/e2e/environment.ts";
import { asOwner } from "./asOwner.ts";

import type { Installation } from "./installation.ts";
import type { Orchard } from "./orchard.ts";

const decodeSaved = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      receipt: Schema.Struct({ item: Schema.String, status: Schema.Literal("SavedToLibrary") }),
      version: Schema.Int,
    }),
  ),
);

const decodeListed = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(
        Schema.Union([
          Schema.Struct({ id: Schema.String }),
          Schema.Struct({ item: Schema.String }),
        ]),
      ),
    }),
  ),
);

const shownItem = {
  project: Schema.NullOr(Schema.String),
  latestVersion: Schema.Int,
  content: Schema.Struct({ text: Schema.String }),
};

const decodeShown = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ ...shownItem, name: Schema.String, path: Schema.Array(Schema.String) }),
      Schema.Struct({
        ...shownItem,
        title: Schema.String,
        folder: Schema.optionalKey(Schema.String),
      }),
    ]),
  ),
);

async function signIn(
  binary: string,
  environment: NodeJS.ProcessEnv,
  hub: Installation,
  cookie: string,
) {
  const login = spawn(binary, ["login", hub.url, "--no-browser"], {
    env: environment,
    stdio: ["pipe", "ignore", "pipe"],
    timeout: 30_000,
  });

  const finished = once(login, "exit");
  const printed: string[] = [];

  for await (const line of createInterface({ input: login.stderr })) {
    const [link] = /https?:\/\/\S+\/oauth\/authorize\S+/u.exec(line) ?? [];

    if (link === undefined) {
      printed.push(line);
      continue;
    }

    const request = Object.fromEntries(new URL(link).searchParams);

    const { redirect } = await asOwner(hub, cookie, (client) =>
      client("ApproveSignIn", { request, access: "edit", historyRead: false }),
    );

    login.stdin.end(`${new URL(Redacted.value(redirect)).searchParams.get("code")}\n`);
  }

  assert.deepEqual(
    await finished,
    [0, null],
    `The CLI couldn't sign in. It printed:\n${printed.join("\n")}`,
  );
}

export async function useLibraryFromCli(
  binary: string,
  directory: string,
  hub: Installation,
  { cookie, creation, library = [] }: Orchard,
) {
  mkdirSync(directory);

  const environment = inheritedEnvironment(
    { FLEETFROG_INSTANCE: "dev", FLEETFROG_CONFIG_DIR: directory },
    directory,
  );

  await signIn(binary, environment, hub, cookie);

  const run = (...arguments_: readonly string[]) =>
    execFileSync(binary, ["library", ...arguments_, "--json"], {
      cwd: directory,
      env: environment,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  const itemsIn = (...arguments_: readonly string[]) =>
    decodeListed(run(...arguments_)).items.map((found) => ("id" in found ? found.id : found.item));

  const write = (name: string, contents: string) =>
    writeFileSync(path.join(directory, name), contents);

  const read = (name: string) => readFileSync(path.join(directory, name), "utf8");
  const { projectId } = creation;
  const place = ["--project", projectId, "--folder", "Notes"];

  write("harvest.md", "Quinces ripen first\n");

  const { receipt, version } = decodeSaved(
    run("save", "harvest.md", "--title", "Harvest notes", ...place),
  );

  const { item } = receipt;
  assert.equal(version, 1);

  write("harvest.md", "Medlars ripen last\n");

  const again = decodeSaved(run("save", "harvest.md", "--item", item, "--expected-version", "1"));
  assert.deepEqual([again.receipt.item, again.version], [item, 2]);

  const { project, latestVersion, content, ...shown } = decodeShown(run("show", item));
  assert.deepEqual([project, latestVersion, content.text], [projectId, 2, "Medlars ripen last\n"]);
  assert.deepEqual(
    "name" in shown ? [shown.name, shown.path.at(-1)] : [shown.title, shown.folder],
    ["Harvest notes.md", "Notes"],
  );

  assert.deepEqual(itemsIn("search", "Medlars"), [item]);
  assert.deepEqual(itemsIn("list", ...place), [item]);

  run("download", item, "first", "--version", "1");
  assert.equal(read("first/harvest.md"), "Quinces ripen first\n");

  mkdirSync(path.join(directory, "site/photos"), { recursive: true });
  write("site/index.html", '<img src="photos/pond.svg">\n');
  write("site/photos/pond.svg", "<svg/>\n");
  const site = decodeSaved(run("save", "site", "--title", "Pond site")).receipt.item;
  run("download", site, "copy");
  assert.equal(read("copy/photos/pond.svg"), read("site/photos/pond.svg"));

  run("archive", item, "--reason", "The season ended", "--replacement", site);
  assert.deepEqual(itemsIn("search", "Medlars"), []);
  assert.deepEqual(itemsIn("search", "Medlars", "--archived"), [item]);
  run("restore", item);
  run("trash", item);
  assert.deepEqual(itemsIn("list", ...place), []);
  run("restore", item, "--trash");
  assert.deepEqual(itemsIn("list", ...place), [item]);

  for (const { item: planted, title, versions } of library.filter(({ trashed }) => !trashed)) {
    const folder = `planted-${planted}`;
    run("download", planted, folder);

    for (const [name, contents] of Object.entries(versions.at(-1) ?? {})) {
      assert.equal(read(path.join(folder, name)), contents, `The CLI changed ${name} in ${title}`);
    }
  }

  run("trash", item);
  run("trash", site);
}
