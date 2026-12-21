import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { assert } from "ubqtest";

import { SourceReceipt } from "@fleetfrog/protocol/dashboard/history";
import { SessionId } from "@fleetfrog/protocol/domain/history";

import { execute, installationWithMachine } from "../client/testInstallation.ts";

export const folder = "/private-path/backend";
export const orchard = "remote:example.test/orchard";

export const decodeApproval = Schema.decodeUnknownEffect(SourceReceipt);

export const setup = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const { rpc, signIn, grant, scan, machineId } = hub;
  const owner = yield* signIn("owner");
  const editor = yield* grant(owner, "edit");
  const reader = yield* grant(owner, "read");
  const project = randomUUID();
  yield* scan("orchard");

  const create = Effect.fnUntraced(function* (
    projectId: string,
    client: typeof editor.client = editor.client,
    key: string = orchard,
  ) {
    yield* execute(client, {
      _tag: "Create",
      projectId,
      name: "Orchard",
      commandId: randomUUID(),
    });
    yield* execute(client, {
      _tag: "Link",
      projectId,
      linkId: randomUUID(),
      commandId: randomUUID(),
      key,
      purpose: "API",
    });
  });

  yield* create(project);

  const approve = {
    _tag: "Approve",
    tool: "codex",
    project,
    machine: machineId,
    folder,
    repository: orchard,
  };

  const response = yield* rpc(owner, approve);
  assert.equal(response.outcome, "Success");

  const { source } = yield* decodeApproval(response.value);

  const session = SessionId.make(randomUUID());
  const key = { source, session, version: 2 };
  const position = { pieces: 0, chain: "" };
  const permit = { _tag: "Permit", grant: reader.id, read: true };
  assert.equal((yield* rpc(owner, permit)).outcome, "Success");

  return { ...hub, owner, editor, reader, project, create, approve, key, position, permit };
});

export const common = { at: null, turn: null, model: null };
export const line = (event: Schema.JsonObject) => JSON.stringify(event) + "\n";
export const header = line({ ...common, kind: "session", body: folder });

export const call = line({
  ...common,
  kind: "call",
  body: "test --revision=1",
  call: "one",
  name: "exec_command",
});

export const correction = line({
  ...common,
  kind: "assistant",
  body: "Corrected to revision two.",
});

export const counts = { input: 40, cached: 12, output: 20, reasoning: 4 };

export const usage = line({
  ...common,
  kind: "usage",
  model: "swift",
  last: counts,
  total: counts,
  request: null,
});

export const approveClaude = Effect.fnUntraced(function* (hub: Effect.Success<typeof setup>) {
  const approval = { ...hub.approve, tool: "claude-code" };
  const response = yield* hub.rpc(hub.owner, approval);
  assert.equal(response.outcome, "Success");

  const { source } = yield* decodeApproval(response.value);

  return { ...hub.key, version: 3, tool: "claude-code", source } as const;
});
