import { createPrivateKey, X509Certificate } from "node:crypto";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { Context, DateTime, Effect, FileSystem, Layer, Schema } from "effect";

import { HubConfig } from "../hubConfig.ts";
import { createSelfSignedCertificate } from "./createSelfSignedCertificate.ts";

import type { CertificateAlgorithm } from "./createSelfSignedCertificate.ts";

export const certificateFolder = "agent-tls";

const validityYears = 20;

interface CertificateFiles {
  readonly certificatePem: string;
  readonly privateKeyPem: string;
}

interface PinnedCertificate extends CertificateFiles {
  readonly fingerprint: string;
}

interface AgentTls {
  readonly ecdsa: PinnedCertificate;
  readonly mlDsa: PinnedCertificate;
}

class UnusableCertificate extends Schema.TaggedError<
  UnusableCertificate,
  { readonly brand: unique symbol }
>()("UnusableCertificate", {
  cause: Schema.Defect(),
}) {
  override readonly message = "The hub can't use its saved certificate for agents.";
}

const checkCertificate = ({ certificatePem, privateKeyPem }: CertificateFiles) =>
  Effect.try({
    try: () => {
      const certificate = new X509Certificate(certificatePem);

      if (!certificate.checkPrivateKey(createPrivateKey(privateKeyPem))) {
        throw new Error("The private key belongs to another certificate.");
      }

      return { certificatePem, privateKeyPem, fingerprint: certificate.fingerprint256 };
    },
    catch: (cause) => new UnusableCertificate({ cause }),
  });

export function agentTlsOptions({ ecdsa, mlDsa }: AgentTls) {
  return {
    cert: [ecdsa.certificatePem, mlDsa.certificatePem],
    key: [ecdsa.privateKeyPem, mlDsa.privateKeyPem],
    sigalgs: "ecdsa_secp256r1_sha256:mldsa65",
    honorCipherOrder: true,
  };
}

export class AgentCertificate extends Context.Service<
  AgentCertificate,
  { readonly tls: AgentTls | null }
>()("fleetfrog/AgentCertificate") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const config = yield* HubConfig;

      if (config.agentTls === "none" || config.demo) {
        return { tls: null };
      }

      const fs = yield* FileSystem.FileSystem;
      const directory = path.join(config.dataDirectory, certificateFolder);

      const certificateFiles = (algorithm: CertificateAlgorithm, prefix: string) => {
        const certificatePath = path.join(directory, `${prefix}certificate.pem`);
        const privateKeyPath = path.join(directory, `${prefix}private-key.pem`);

        const read = Effect.all({
          certificatePem: fs.readFileString(certificatePath),
          privateKeyPem: fs.readFileString(privateKeyPath),
        });

        const create = Effect.map(DateTime.now, (now) =>
          createSelfSignedCertificate({
            algorithm,
            commonName: "FleetFrog hub",
            notBefore: DateTime.toDate(DateTime.subtract(now, { days: 1 })),
            notAfter: DateTime.toDate(DateTime.add(now, { years: validityYears })),
          }),
        );

        const save = Effect.fnUntraced(function* (created: CertificateFiles) {
          yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
          yield* fs
            .writeFileString(privateKeyPath, created.privateKeyPem, { mode: 0o600 })
            .pipe(
              Effect.andThen(fs.writeFileString(certificatePath, created.certificatePem)),
              Effect.uninterruptible,
            );
        });

        return { read, create, save };
      };

      const ecdsa = certificateFiles("ecdsa-p256", "");
      const mlDsa = certificateFiles("ml-dsa-65", "ml-dsa-65-");

      return {
        tls: {
          ecdsa: yield* ecdsa.read.pipe(
            Effect.catchReason("PlatformError", "NotFound", () =>
              ecdsa.create.pipe(Effect.tap(ecdsa.save)),
            ),
            Effect.flatMap(checkCertificate),
          ),
          mlDsa: yield* mlDsa.read.pipe(
            Effect.flatMap(checkCertificate),
            Effect.catch(() =>
              mlDsa.create.pipe(
                Effect.tap((created) =>
                  mlDsa
                    .save(created)
                    .pipe(
                      Effect.catch((cause) =>
                        Effect.logWarning(
                          "Couldn't save the hub's ML-DSA certificate, so the next start makes another",
                          cause,
                        ),
                      ),
                    ),
                ),
                Effect.flatMap(checkCertificate),
              ),
            ),
          ),
        },
      };
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer));
}
