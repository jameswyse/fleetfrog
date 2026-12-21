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

const phase = process.argv[1];
const email = "orchard@example.com";

if (phase === "owner") {
  const password = randomUUID();

  process.stdout.write(JSON.stringify({ email, password, displayName: "Orchard owner" }));
} else {
  const input = readFileSync(0, "utf8");
  const grants = "/rpc/projects/grants";
  const projects = "/rpc/projects";

  async function readProject(cookie, projectId) {
    const snapshot = await (await post(projects, null, { cookie })).json();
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
    const query = { _tag: "Search", text: "Orchard recovery", project };
    const { hits } = await (await post("/rpc/history", query, { cookie })).json();

    return hits;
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

    const grant = await (
      await post(grants, { _tag: "IssueAll", access: "edit" }, { cookie })
    ).json();

    const command = {
      _tag: "Create",
      name: "Orchard",
      projectId: randomUUID(),
      commandId: randomUUID(),
    };

    const receipt = await (
      await post(projects, command, { authorization: "Bearer " + grant.token })
    ).json();

    assert.equal(receipt.status, "Saved");
    assert.equal(receipt.revision, 1);
    const initial = await readProject(cookie, command.projectId);
    assert(
      initial.name === command.name && initial.revision === 1,
      "Initial project did not match",
    );
    await post(grants, { _tag: "Revoke", id: grant.id, revision: 1 }, { cookie });

    const later = await (
      await post(grants, { _tag: "IssueAll", access: "edit" }, { cookie })
    ).json();

    await post(projects, null, { authorization: "Bearer " + later.token });
    process.stdout.write(JSON.stringify({ cookie, token: grant.token, command, later, password }));
  } else if (phase === "revoke") {
    const { cookie, later, command } = JSON.parse(input);
    await post(grants, { _tag: "Revoke", id: later.id, revision: 1 }, { cookie });
    await post(projects, null, { authorization: "Bearer " + later.token }, 403);
    const hits = await searchRecovery(cookie, command.projectId);
    assert.equal(hits.length, 2);
    const removed = hits.find((hit) => hit.snippet === sessionText("removed"));
    assert(removed);
    const receipts = [];

    for (const session of [removed.session, randomUUID()]) {
      const receipt = await (
        await post("/rpc/history", { _tag: "Purge", session }, { cookie })
      ).json();

      assert.equal(receipt.session, session);
      receipts.push(receipt);
    }

    process.stdout.write(JSON.stringify(receipts));
  } else if (phase === "recover") {
    const client = JSON.parse(input);
    await post(projects, null, { cookie: client.cookie }, 403);
    const rolledBack = { authorization: "Bearer " + client.later.token };
    await post(projects, null, rolledBack, 403);
    await post(projects, client.command, rolledBack, 403);
    const login = await post("/auth/login", { email, password: client.password });
    const cookie = login.headers.getSetCookie()[0].split(";")[0];
    const hits = await searchRecovery(cookie, client.command.projectId);
    assert.deepEqual(
      hits.map((hit) => hit.snippet),
      [sessionText("retained")],
    );
    process.stdout.write(JSON.stringify({ ...client, cookie }));
  } else if (phase === "checkpoint") {
    const { cookie, command } = JSON.parse(input);
    process.stdout.write(digest(await readProject(cookie, command.projectId)));
  } else {
    assert.equal(phase, "verify");
    const { cookie, token, command } = JSON.parse(input);
    const revoked = { authorization: "Bearer " + token };
    await post(projects, null, revoked, 403);
    await post(projects, command, revoked, 403);
    const before = await readProject(cookie, command.projectId);
    const receipt = await (await post(projects, command, { cookie })).json();
    assert.equal(receipt.revision, 1);
    assert.notEqual(receipt.status, "Unchanged", "Recovery lost the original receipt");
    const after = await readProject(cookie, command.projectId);
    assert(digest(after) === digest(before), "Replay changed the project");
    process.stdout.write(
      "The original command preserved the current project. The revoked grant cannot read or retry.\n",
    );
  }
}
