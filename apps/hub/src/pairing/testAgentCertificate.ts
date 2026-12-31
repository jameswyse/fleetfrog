import { Layer } from "effect";

import { AgentCertificate } from "./agentCertificate.ts";

export const TestAgentCertificate = Layer.succeed(AgentCertificate)({
  tls: {
    ecdsa: { certificatePem: "unused", privateKeyPem: "unused", fingerprint: "AB:CD" },
    mlDsa: { certificatePem: "unused", privateKeyPem: "unused", fingerprint: "12:34" },
  },
});
