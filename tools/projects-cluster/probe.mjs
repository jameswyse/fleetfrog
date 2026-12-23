import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

async function post(path, body, headers = {}, status = 200) {
  const response = await fetch("http://127.0.0.1:7420" + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });

  assert.equal(response.status, status, path + " returned " + response.status);

  return response;
}

class ProjectsUnavailable extends Error {}

let rpcId = 0;

async function rpc(tag, payload, headers, expectedError) {
  const id = String(++rpcId);
  const started = performance.now();

  const response = await fetch("http://127.0.0.1:7420/client", {
    method: "POST",
    headers: { "content-type": "application/x-ndjson", ...headers },
    body:
      JSON.stringify({
        _tag: "Request",
        id,
        tag,
        payload,
        headers: [],
      }) + "\n",
    signal: AbortSignal.timeout(120000),
  });

  assert.equal(response.status, 200, "/client returned " + response.status);

  let exit;

  for (const line of (await response.text()).split("\n")) {
    if (line.trim() === "") {
      continue;
    }

    let message;

    try {
      message = JSON.parse(line);
    } catch {
      assert.fail(tag + " returned invalid NDJSON");
    }

    if (message?._tag === "Exit" && String(message.requestId) === id) {
      exit = message.exit;
    } else if (message?._tag === "Defect") {
      assert.fail(tag + " failed at the protocol level");
    }
  }

  assert(exit, tag + " did not return an RPC exit");
  const cause = Array.isArray(exit.cause) ? exit.cause : [];

  if (expectedError === undefined) {
    if (exit._tag !== "Success") {
      const reason = cause.find((item) => item?._tag === "Fail")?.error?._tag;

      const category = [
        "Denied",
        "StorageUnavailable",
        "ProjectsUnavailable",
        "Conflict",
        "CommandIdReused",
        "ProjectMissing",
        "RevisionConflict",
        "ProjectNotVisible",
      ].find((name) => name === reason);

      const failure = `${tag} failed after ${Math.round(performance.now() - started)} ms (${category ?? "unknown failure"})`;

      if (exit._tag === "Failure" && cause.length === 1 && category === "ProjectsUnavailable") {
        throw new ProjectsUnavailable(failure);
      }

      assert.fail(failure);
    }

    return exit.value;
  }

  assert.equal(exit._tag, "Failure", tag + " was expected to fail with " + expectedError);
  assert(
    cause.some((reason) => reason._tag === "Fail" && reason.error?._tag === expectedError),
    tag + " did not fail with " + expectedError,
  );

  return undefined;
}

const phase = process.argv[1];
const email = "orchard@example.com";

if (phase === "owner") {
  const password = randomUUID();

  process.stdout.write(JSON.stringify({ email, password, displayName: "Orchard owner" }));
} else {
  const input = readFileSync(0, "utf8");

  async function readProject(cookie, projectId) {
    const snapshot = await rpc("ReadProjects", {}, { cookie });
    const matches = snapshot.projects.filter((project) => project.projectId === projectId);
    assert.equal(matches.length, 1);
    const { name, revision, links } = matches[0];

    return {
      name,
      revision,
      links: links.map(({ linkId, key, purpose, revision: linkRevision }) => ({
        linkId,
        key,
        purpose,
        revision: linkRevision,
      })),
    };
  }

  function digest(project) {
    return createHash("sha256").update(JSON.stringify(project)).digest("hex");
  }

  async function searchRecovery(cookie, project) {
    const { hits } = await rpc("Search", { text: "Orchard recovery", project }, { cookie });

    return hits;
  }

  function create(command, headers, expectedError) {
    return rpc(
      "Create",
      { name: command.name, projectId: command.projectId, commandId: command.commandId },
      headers,
      expectedError,
    );
  }

  async function replay(command, cookie) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await create(command, { cookie });
      } catch (error) {
        if (!(error instanceof ProjectsUnavailable) || attempt === 6) {
          throw error;
        }

        const delay = 2 ** attempt;
        process.stderr.write(`${error.message}. Retrying the original command in ${delay} s.\n`);
        await new Promise((resolve) => setTimeout(resolve, delay * 1000));
      }
    }
  }

  function sessionText(name) {
    const { machineId } = JSON.parse(readFileSync("/tmp/" + name + "/agent.json", "utf8"));

    return "Orchard recovery " + machineId;
  }

  if (phase === "write") {
    const { password } = JSON.parse(input);

    const login = await post(
      "/auth/login",
      { email, password },
      {
        origin: "https://127.0.0.1:7420",
        "x-forwarded-proto": "https",
      },
    );

    assert(
      login.headers.getSetCookie()[0].split(/;\s*/).includes("Secure"),
      "Expected a secure session cookie",
    );
    const cookie = login.headers.getSetCookie()[0].split(";")[0];
    const grant = await rpc("IssueGrant", { access: "edit" }, { cookie });

    const command = {
      _tag: "Create",
      name: "Orchard",
      projectId: randomUUID(),
      commandId: randomUUID(),
    };

    const receipt = await create(command, { authorization: "Bearer " + grant.token });

    assert.equal(receipt.status, "Saved");
    assert.equal(receipt.revision, 1);
    const initial = await readProject(cookie, command.projectId);
    assert(
      initial.name === command.name && initial.revision === 1,
      "Initial project did not match",
    );
    await rpc("Revoke", { id: grant.id, revision: 1 }, { cookie });
    const later = await rpc("IssueGrant", { access: "edit" }, { cookie });
    await rpc("ReadProjects", {}, { authorization: "Bearer " + later.token });
    process.stdout.write(JSON.stringify({ cookie, token: grant.token, command, later, password }));
  } else if (phase === "revoke") {
    const { cookie, later, command } = JSON.parse(input);
    await rpc("Revoke", { id: later.id, revision: 1 }, { cookie });
    await rpc("ReadProjects", {}, { authorization: "Bearer " + later.token }, "Denied");
    const hits = await searchRecovery(cookie, command.projectId);
    assert.equal(hits.length, 2);
    const removed = hits.find((hit) => hit.snippet === sessionText("removed"));
    assert(removed);
    const receipts = [];

    for (const session of [removed.session, randomUUID()]) {
      const receipt = await rpc("Purge", { session, otherCopies: 0 }, { cookie });

      assert.equal(receipt.session, session);
      receipts.push(receipt);
    }

    process.stdout.write(JSON.stringify(receipts));
  } else if (phase === "recover") {
    const client = JSON.parse(input);
    await rpc("ReadProjects", {}, { cookie: client.cookie }, "Denied");
    const rolledBack = { authorization: "Bearer " + client.later.token };
    await rpc("ReadProjects", {}, rolledBack, "Denied");
    await create(client.command, rolledBack, "Denied");
    const login = await post("/auth/login", { email, password: client.password });
    const cookie = login.headers.getSetCookie()[0].split(";")[0];
    const hits = await searchRecovery(cookie, client.command.projectId);
    assert.deepEqual(
      hits.map((hit) => hit.snippet),
      [sessionText("retained")],
    );
    process.stdout.write(JSON.stringify({ ...client, cookie }));
  } else if (phase === "library-save") {
    const { cookie } = JSON.parse(input);

    const { address } = await rpc(
      "StartLibrarySave",
      {
        save: randomUUID(),
        to: { _tag: "New", title: "Orchard map", project: null },
        files: [{ path: "map.txt", size: email.length }],
      },
      { cookie },
    );

    const saved = await fetch(`http://127.0.0.1:7420${address}/map.txt`, {
      method: "PUT",
      body: email,
    });

    assert.equal(saved.status, 200, "The Library refused a file");
  } else if (phase === "library-read") {
    const { cookie } = JSON.parse(input);

    const { items } = await rpc(
      "LibraryItems",
      { sort: { by: "saved", descending: true } },
      { cookie },
    );

    assert.deepEqual(
      items.map(({ title, version }) => ({ title, version })),
      [{ title: "Orchard map", version: 1 }],
    );

    const file = await fetch(`http://127.0.0.1:7420/library-files/${items[0].item}/1/map.txt`, {
      headers: { cookie },
    });

    assert.equal(file.status, 200, "The Library didn't serve a file");
    assert.equal(await file.text(), email, "The Library lost a file");
  } else if (phase === "checkpoint") {
    const { cookie, command } = JSON.parse(input);
    process.stdout.write(digest(await readProject(cookie, command.projectId)));
  } else if (phase === "rename") {
    const { cookie, command } = JSON.parse(input);
    const { name, revision } = await readProject(cookie, command.projectId);

    const edit = {
      projectId: command.projectId,
      commandId: randomUUID(),
      name: name + " Labs",
      revision,
    };

    const receipt = await rpc("Rename", edit, { cookie });

    assert.equal(receipt.status, "Saved");
    assert.equal(receipt.revision, revision + 1);
    const renamed = await readProject(cookie, command.projectId);
    assert.equal(renamed.name, edit.name);
  } else {
    assert.equal(phase, "verify");
    const { cookie, token, command } = JSON.parse(input);
    const revoked = { authorization: "Bearer " + token };
    await rpc("ReadProjects", {}, revoked, "Denied");
    await create(command, revoked, "Denied");
    const before = await readProject(cookie, command.projectId);
    const receipt = await replay(command, cookie);
    assert.equal(receipt.revision, 1);
    assert.notEqual(receipt.status, "Unchanged", "Recovery lost the original receipt");
    const after = await readProject(cookie, command.projectId);
    assert(digest(after) === digest(before), "Replay changed the project");
    process.stdout.write(
      "The original command preserved the current project. The revoked grant cannot read or retry.\n",
    );
  }
}
