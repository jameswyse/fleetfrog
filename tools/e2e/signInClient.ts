import { once } from "node:events";
import { createServer } from "node:http";

import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientInformationMixed,
  type OAuthTokens,
} from "@modelcontextprotocol/client";
import { Predicate } from "effect";

export async function startSignInClient(address: string, name: string) {
  const answers: URL[] = [];

  const server = createServer((request, response) => {
    answers.push(new URL(request.url ?? "/", "http://127.0.0.1"));
    response.end("The client got its answer.");
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const listening = server.address();

  if (listening === null || Predicate.isString(listening)) {
    throw new Error("The sign-in client has no port.");
  }

  const redirectUrl = `http://127.0.0.1:${listening.port}/callback`;
  const state = crypto.randomUUID();
  let registration: OAuthClientInformationMixed | undefined;
  let saved: OAuthTokens | undefined;
  let verifier = "";
  const requests: URL[] = [];

  const transport = () =>
    new StreamableHTTPClientTransport(new URL(address), {
      authProvider: {
        redirectUrl,
        clientMetadata: { client_name: name, redirect_uris: [redirectUrl] },
        state: () => state,
        clientInformation: () => registration,
        saveClientInformation: (information) => {
          registration = information;
        },
        tokens: () => saved,
        saveTokens: (tokens) => {
          saved = tokens;
        },
        redirectToAuthorization: (url) => {
          requests.push(url);
        },
        saveCodeVerifier: (value) => {
          verifier = value;
        },
        codeVerifier: () => verifier,
      },
    });

  const listTools = async () => {
    const client = new Client({ name, version: "1" });
    await client.connect(transport());

    try {
      const { tools } = await client.listTools();

      return tools.map((tool) => tool.name);
    } finally {
      await client.close();
    }
  };

  return {
    listTools,
    requestSignIn: async () => {
      requests.length = 0;

      try {
        await listTools();
      } catch (error) {
        if (!(error instanceof UnauthorizedError)) {
          throw error;
        }
      }

      const request = requests.at(-1);

      if (request === undefined) {
        throw new Error("The hub didn't ask the client to sign in.");
      }

      return request.href;
    },
    finishSignIn: async () => {
      const answer = answers.at(-1)?.searchParams;

      if (answer?.get("state") !== state) {
        throw new Error("The client got no answer to its own request.");
      }

      await transport().finishAuth(answer);
    },
    refusal: () => answers.at(-1)?.searchParams.get("error"),
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}
