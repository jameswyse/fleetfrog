import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, Schedule, Schema } from "effect";
import { ChildProcess } from "effect/process";
import { assert, test } from "ubqtest";

import { installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath } from "./testCli.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const decodeFiles = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ code: Schema.NullOr(Schema.String) })),
);

const decodeSaved = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

const temporaryFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(tmpdir(), "fleetfrog-linked-"))),
  (folder) => Effect.sync(() => rmSync(folder, { recursive: true })),
);

const codeFrom1_6 = () => {
  const { d = "", x = "" } = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });

  const key = Buffer.concat([
    Buffer.from("3051020101300506032b657004220420", "hex"),
    Buffer.from(d, "base64url"),
    Buffer.from("812100", "hex"),
    Buffer.from(x, "base64url"),
  ]);

  return "fft1_" + key.toString("base64url");
};

const startAgent = Effect.fnUntraced(function* (
  agentUrl: string,
  { machineId, token }: { readonly machineId: MachineId; readonly token: string },
  program: string = cliPath,
) {
  const home = yield* temporaryFolder;
  const config = path.join(home, "config");
  const folder = path.join(home, "Shared");
  mkdirSync(config);
  chmodSync(config, 0o700);
  mkdirSync(folder);
  writeFileSync(
    path.join(config, "agent.json"),
    JSON.stringify({ agentUrl: agentUrl.replace("http", "ws"), machineId, token }),
    { mode: 0o600 },
  );
  writeFileSync(path.join(config, "menu-bar.json"), '{"visible":false}');

  const env = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    XDG_STATE_HOME: home,
    FLEETFROG_INSTANCE: "client-tests",
    FLEETFROG_CONFIG_DIR: config,
  };

  const files = (args: ReadonlyArray<string>, input = "") => {
    const run = spawnSync(program, ["agent", "files", ...args, "--json"], { env, input });
    assert.equal(run.status, 0, run.stderr.toString());

    return decodeFiles(run.stdout.toString());
  };

  const forgetCode = () => {
    const saved = path.join(config, "transfers.json");
    const { code, ...settings } = decodeSaved(readFileSync(saved, "utf8"));
    assert(code);
    writeFileSync(saved, JSON.stringify(settings));
  };

  const start = ChildProcess.make(program, ["agent", "run"], { env, stdout: "ignore" });

  return { folder, files, forgetCode, start };
});

const transfer = Effect.fnUntraced(function* (code: "new" | "from 1.6") {
  const hub = yield* installationWithMachine;

  const client = yield* makeClient({
    url: hub.url,
    headers: { cookie: yield* hub.signIn("admin") },
  });

  const receiving = yield* hub.addMachine;
  const agentUrl = yield* hub.serveAgents;
  const from = yield* startAgent(agentUrl, hub);
  const to = yield* startAgent(agentUrl, receiving);

  if (code === "new") {
    const created = from.files(["--send", from.folder]).code;
    assert(created);
    assert.equal(from.files(["--code"]).code, created);
    to.files(["--join", "--receive", to.folder], created);
    assert.equal(to.files(["--code"]).code, created);
  } else {
    const shared = codeFrom1_6();
    from.files(["--join", "--send", from.folder], shared);
    to.files(["--join", "--receive", to.folder], shared);
    from.forgetCode();
    to.forgetCode();
  }

  const contents = randomBytes(600_000);
  writeFileSync(path.join(from.folder, "lilypad.bin"), contents);
  yield* from.start;
  yield* to.start;

  const review = yield* client("TransferFiles", {
    request: {
      _tag: "Review",
      machine: hub.machineId,
      to: receiving.machineId,
      names: ["lilypad.bin"],
      folder: ".",
      destination: ".",
    },
  }).pipe(
    Effect.repeat({
      until: (result) =>
        result._tag !== "Failed" || !result.message.startsWith("Choose two online"),
      schedule: Schedule.spaced("100 millis"),
    }),
  );

  assert(review._tag === "Review", JSON.stringify(review));

  yield* client("TransferFiles", { request: { _tag: "Send", id: review.id, replace: false } });

  const finished = yield* client("TransferFiles", {
    request: { _tag: "Status", id: review.id },
  }).pipe(
    Effect.repeat({
      until: ({ _tag }) => _tag !== "Running" && _tag !== "Reconnecting",
      schedule: Schedule.spaced("100 millis"),
    }),
  );

  assert.equal(finished._tag, "Complete", JSON.stringify(finished));
  assert(readFileSync(path.join(to.folder, "lilypad.bin")).equals(contents));
});

for (const code of ["new", "from 1.6"] as const) {
  test(
    `machines linked with a code ${code} send a file through the hub`,
    liveEffect(() => transfer(code).pipe(Effect.provide(NodeServices.layer))),
  );
}
