import { randomInt } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";

import { Predicate } from "effect";

const belowOutgoingConnections = { first: 20_000, end: 32_768 };
let nextPort = randomInt(belowOutgoingConnections.first, belowOutgoingConnections.end);

export async function freePort(): Promise<number> {
  const port = nextPort;
  nextPort = port + 1 < belowOutgoingConnections.end ? port + 1 : belowOutgoingConnections.first;

  const server = createServer().listen(port, "127.0.0.1");

  try {
    await once(server, "listening");
  } catch (error) {
    if (Predicate.hasProperty(error, "code") && error.code === "EADDRINUSE") {
      return freePort();
    }

    throw error;
  }

  server.close();
  await once(server, "close");

  return port;
}
