import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";

const { cookie } = JSON.parse(readFileSync(0, "utf8"));
const signal = AbortSignal.timeout(15000);

async function rpc(tag, payload) {
  const socket = new WebSocket("ws://127.0.0.1:7420/rpc", { headers: { cookie } });

  try {
    await once(socket, "open", { signal });
    socket.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] }));
    const [event] = await once(socket, "message", { signal });
    const response = JSON.parse(event.data);
    assert.equal(response._tag, "Exit");
    assert.equal(response.exit._tag, "Success", tag + " failed");

    return response.exit.value;
  } finally {
    socket.close();
  }
}

const phase = process.argv[1];

if (phase === "pair") {
  const ids = [];

  for (const name of ["retained", "removed"]) {
    const home = "/tmp/" + name;
    mkdirSync(home, { mode: 0o700 });
    const { code, certificateFingerprint, endpoint } = await rpc("CreatePairingOffer", null);
    assert.equal(endpoint._tag, "DashboardHost");
    const agentUrl = endpoint.scheme + "://127.0.0.1:" + endpoint.port;
    const invite = { code, certificateFingerprint, agentUrl };

    const result = spawnSync(
      "/tmp/fleetfrog",
      ["pair", "ffp1_" + Buffer.from(JSON.stringify(invite)).toString("base64url")],
      {
        env: {
          HOME: home,
          FLEETFROG_INSTANCE: "dev",
          FLEETFROG_CONFIG_DIR: home,
        },
        stdio: "ignore",
        timeout: 15000,
      },
    );

    assert.equal(result.status, 0, "Rust agent pairing failed");
    ids.push(JSON.parse(readFileSync(home + "/agent.json", "utf8")).machineId);
  }

  assert.notEqual(ids[0], ids[1]);
  process.stdout.write(JSON.stringify([ids[0]]));
} else {
  assert.equal(phase, "remove");
  const { machineId } = JSON.parse(readFileSync("/tmp/removed/agent.json", "utf8"));
  await rpc("RemoveMachine", { machineId });
}
