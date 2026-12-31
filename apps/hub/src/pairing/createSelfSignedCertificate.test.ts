import { createPrivateKey, X509Certificate } from "node:crypto";

import { assert, describe, test } from "ubqtest";

import { createSelfSignedCertificate } from "./createSelfSignedCertificate.ts";

describe("createSelfSignedCertificate", () => {
  for (const [algorithm, keyType] of [
    ["ecdsa-p256", "ec"],
    ["ml-dsa-65", "ml-dsa-65"],
  ] as const) {
    test(`produces an ${algorithm} certificate Node parses, that verifies with its own key and matches the private key`, () => {
      const { certificatePem, privateKeyPem } = createSelfSignedCertificate({
        algorithm,
        commonName: "FleetFrog hub",
        notBefore: new Date("2026-01-01T00:00:00Z"),
        notAfter: new Date("2060-01-01T00:00:00Z"),
      });

      const certificate = new X509Certificate(certificatePem);

      assert.equal(certificate.publicKey.asymmetricKeyType, keyType);
      assert.equal(certificate.subject, "CN=FleetFrog hub");
      assert.equal(certificate.validToDate.toISOString(), "2060-01-01T00:00:00.000Z");
      assert.equal(certificate.verify(certificate.publicKey), true);
      assert.equal(certificate.checkPrivateKey(createPrivateKey(privateKeyPem)), true);
    });
  }
});
