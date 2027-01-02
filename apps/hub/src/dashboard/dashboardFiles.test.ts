import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeHttpPlatform, NodeServices } from "@effect/platform-node";
import { Layer } from "effect";
import { HttpRouter } from "effect/http";
import { assert, describe, test } from "ubqtest";

import { dashboardFiles } from "./dashboardFiles.ts";

const dashboard = "<!doctype html><title>FleetFrog</title>";

async function open(address: string, accept = "text/html") {
  const root = await mkdtemp(path.join(tmpdir(), "fleetfrog-dashboard-"));
  await writeFile(path.join(root, "index.html"), dashboard);

  const server = HttpRouter.toWebHandler(
    dashboardFiles(root).pipe(
      Layer.provide(NodeHttpPlatform.layer),
      Layer.provide(NodeServices.layer),
    ),
    { disableLogger: true },
  );

  try {
    const response = await server.handler(
      new Request(`http://fleet.example${address}`, { headers: { accept } }),
    );

    return { status: response.status, text: await response.text() };
  } finally {
    await server.dispose();
    await rm(root, { recursive: true });
  }
}

describe("reloading a dashboard page", () => {
  for (const address of [
    "/skills",
    "/skills/set/AGENTS.md",
    "/skills/set/mulch/edit/references/how%20to.md",
    "/skills/set/mulch/edit/scripts/check.sh",
  ]) {
    test(`opens the dashboard at ${address}`, async () => {
      assert.deepEqual(await open(address), { status: 200, text: dashboard });
    });
  }

  test("still answers 404 for a file the dashboard doesn't have", async () => {
    assert.equal((await open("/assets/missing.js", "*/*")).status, 404);
    assert.equal((await open("/missing.png")).status, 404);
  });
});
