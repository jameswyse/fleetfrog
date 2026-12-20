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

if (phase === "setup") {
  const password = randomUUID();

  const response = await post("/auth/methods", {
    _tag: "EnablePasswords",
    email,
    password,
    displayName: "Orchard owner",
  });

  assert.equal((await response.json())._tag, "SignedIn");
  process.stdout.write(password);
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

  if (phase === "write") {
    const login = await post("/auth/login", { email, password: input });
    const cookie = login.headers.getSetCookie()[0].split(";")[0];
    const grant = await (await post(grants, { access: "edit" }, { cookie })).json();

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
    await post(grants, { revoke: grant.id }, { cookie });
    process.stdout.write(JSON.stringify({ cookie, token: grant.token, command }));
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
