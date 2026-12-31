import { X509Certificate } from "node:crypto";
import { createServer } from "node:https";
import path from "node:path";
import { connect } from "node:tls";

import { NodeFileSystem } from "@effect/platform-node";
import { Effect, FileSystem, Layer, Predicate } from "effect";
import { assert, describe, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { testHubConfig } from "../testHubConfig.ts";
import { AgentCertificate, agentTlsOptions, certificateFolder } from "./agentCertificate.ts";

const startIn = (dataDirectory: string) =>
  Effect.gen(function* () {
    const { tls } = yield* AgentCertificate;
    assert(tls);

    return tls;
  }).pipe(
    Effect.provide(AgentCertificate.layer.pipe(Layer.provide(testHubConfig({ dataDirectory })))),
  );

const temporaryHub = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dataDirectory = yield* fs.makeTempDirectoryScoped();

  return { fs, dataDirectory, folder: path.join(dataDirectory, certificateFolder) };
});

const listen = Effect.fnUntraced(function* (options: ReturnType<typeof agentTlsOptions>) {
  const server = yield* Effect.acquireRelease(
    Effect.sync(() => createServer(options)),
    (running) => Effect.sync(() => running.close()),
  );

  return yield* Effect.callback<number>((resume) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert(Predicate.hasProperty(address, "port") && Predicate.isNumber(address.port));
      resume(Effect.succeed(address.port));
    });
  });
});

const fingerprintShownTo = (port: number, sigalgs: string, ca: string) =>
  Effect.callback<string>((resume) => {
    const socket = connect(
      {
        port,
        host: "127.0.0.1",
        sigalgs,
        ca,
        ecdhCurve: "X25519MLKEM768",
        checkServerIdentity: () => undefined,
      },
      () => {
        resume(Effect.succeed(socket.getPeerCertificate().fingerprint256));
        socket.destroy();
      },
    );

    socket.once("error", (error) => resume(Effect.die(error)));
  });

describe("AgentCertificate", () => {
  test(
    "adds an ML-DSA-65 certificate to a hub that has only a P-256 one, and keeps both",
    liveEffect(() =>
      Effect.gen(function* () {
        const { fs, dataDirectory, folder } = yield* temporaryHub;
        const first = yield* startIn(dataDirectory);
        yield* fs.remove(path.join(folder, "ml-dsa-65-certificate.pem"));
        yield* fs.remove(path.join(folder, "ml-dsa-65-private-key.pem"));

        const upgraded = yield* startIn(dataDirectory);
        assert.deepEqual(upgraded.ecdsa, first.ecdsa);
        assert.notEqual(upgraded.mlDsa.fingerprint, first.mlDsa.fingerprint);
        assert.equal(
          new X509Certificate(upgraded.mlDsa.certificatePem).publicKey.asymmetricKeyType,
          "ml-dsa-65",
        );

        assert.deepEqual(yield* startIn(dataDirectory), upgraded);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    ),
  );

  test(
    "replaces an ML-DSA-65 certificate that was only partly written",
    liveEffect(() =>
      Effect.gen(function* () {
        const { fs, dataDirectory, folder } = yield* temporaryHub;
        const first = yield* startIn(dataDirectory);
        yield* fs.writeFileString(path.join(folder, "ml-dsa-65-certificate.pem"), "");

        const restarted = yield* startIn(dataDirectory);
        assert.deepEqual(restarted.ecdsa, first.ecdsa);
        assert.deepEqual(yield* startIn(dataDirectory), restarted);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    ),
  );

  test(
    "starts with its P-256 certificate when it can't save an ML-DSA-65 one",
    liveEffect(() =>
      Effect.gen(function* () {
        const { fs, dataDirectory, folder } = yield* temporaryHub;
        const first = yield* startIn(dataDirectory);

        for (const name of ["ml-dsa-65-certificate.pem", "ml-dsa-65-private-key.pem"]) {
          yield* fs.remove(path.join(folder, name));
          yield* fs.makeDirectory(path.join(folder, name));
        }

        assert.deepEqual((yield* startIn(dataDirectory)).ecdsa, first.ecdsa);
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    ),
  );

  test(
    "shows the ML-DSA-65 certificate only to agents that ask for nothing else",
    liveEffect(() =>
      Effect.gen(function* () {
        const { dataDirectory } = yield* temporaryHub;
        const tls = yield* startIn(dataDirectory);
        const port = yield* listen(agentTlsOptions(tls));

        for (const [offered, expected] of [
          ["ecdsa_secp256r1_sha256", tls.ecdsa],
          ["ecdsa_secp256r1_sha256:mldsa65", tls.ecdsa],
          ["mldsa65:ecdsa_secp256r1_sha256", tls.ecdsa],
          ["mldsa65", tls.mlDsa],
        ] as const) {
          assert.equal(
            yield* fingerprintShownTo(port, offered, expected.certificatePem),
            expected.fingerprint,
            offered,
          );
        }
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
    ),
  );
});
