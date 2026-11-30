import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { connect, createServer } from "node:tls";

import { Effect } from "effect";
import { assert, describe, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { temporaryDirectory } from "../testing/temporaryDirectory.ts";
import { fetchPinnedCertificate, pinnedTlsOptions } from "./hubTls.ts";

import type { Server } from "node:tls";

function createCertificate(options: { readonly directory: string; readonly name: string }) {
  const keyPath = path.join(options.directory, `${options.name}-key.pem`);
  const certificatePath = path.join(options.directory, `${options.name}-certificate.pem`);

  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=FleetFrog test hub",
      "-keyout",
      keyPath,
      "-out",
      certificatePath,
    ],
    { stdio: "ignore" },
  );

  return {
    certificatePem: readFileSync(certificatePath, "utf8"),
    privateKeyPem: readFileSync(keyPath, "utf8"),
  };
}

const certificates = temporaryDirectory("fleetfrog-tls-").pipe(
  Effect.map((directory) => ({
    hub: createCertificate({ directory, name: "hub" }),
    impostor: createCertificate({ directory, name: "impostor" }),
  })),
);

const hubServer = (hub: ReturnType<typeof createCertificate>) =>
  Effect.acquireRelease(
    Effect.callback<Server>((resume) => {
      const server = createServer({ cert: hub.certificatePem, key: hub.privateKeyPem }, (socket) =>
        socket.end(),
      );

      server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
    }),
    (server) => Effect.sync(() => server.close()),
  ).pipe(
    Effect.flatMap((server) => {
      const address = server.address();

      return address instanceof Object
        ? Effect.succeed(address.port)
        : Effect.die(new Error("The test server is not listening on a TCP port."));
    }),
  );

function handshake(options: { readonly port: number; readonly pinned: string }) {
  return Effect.callback<"accepted" | "rejected">((resume) => {
    const socket = connect({
      host: "127.0.0.1",
      port: options.port,
      ...pinnedTlsOptions(options.pinned),
    });

    socket.once("secureConnect", () => {
      socket.destroy();
      resume(Effect.succeed("accepted"));
    });
    socket.once("error", () => resume(Effect.succeed("rejected")));
  });
}

describe("hub certificate pinning", () => {
  test(
    "accepts the pinned certificate and rejects any other before sending data",
    testEffect(() =>
      Effect.gen(function* () {
        const { hub, impostor } = yield* certificates;
        const port = yield* hubServer(hub);

        assert.equal(yield* handshake({ port, pinned: hub.certificatePem }), "accepted");
        assert.equal(yield* handshake({ port, pinned: impostor.certificatePem }), "rejected");
      }),
    ),
  );

  test(
    "fetches the hub certificate only when it matches the pairing fingerprint",
    testEffect(() =>
      Effect.gen(function* () {
        const { hub, impostor } = yield* certificates;
        const port = yield* hubServer(hub);
        const url = new URL(`wss://127.0.0.1:${port}`);
        const fingerprint = new X509Certificate(hub.certificatePem).fingerprint256;
        const pinned = yield* fetchPinnedCertificate({ url, fingerprint });

        const mismatch = yield* fetchPinnedCertificate({
          url,
          fingerprint: new X509Certificate(impostor.certificatePem).fingerprint256,
        }).pipe(Effect.flip);

        assert.equal(new X509Certificate(pinned).fingerprint256, fingerprint);
        assert.equal(mismatch._tag, "CertificateMismatch");
      }),
    ),
  );
});
