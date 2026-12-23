import { Effect, Schema } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { FetchHttpClient } from "effect/http";

const Found = Schema.Struct({ sessions: Schema.Array(Schema.Struct({ link: Schema.String })) });
const Refused = Schema.fromJsonString(Schema.Struct({ reason: Schema.String }));

interface Search {
  readonly address: string;
  readonly token: string;
  readonly text: string;
}

const search = Effect.fnUntraced(function* ({ address, token, text }: Search) {
  const transport = yield* McpClient.http({
    url: address,
    protocol: McpProtocol.v2025_11_25,
    headers: { authorization: `Bearer ${token}` },
  });

  const client = yield* McpClient.make({ name: "e2e", version: "1" }).pipe(
    Effect.provideService(McpClient.Transport, transport),
  );

  const tool = (yield* client.listTools()).find(({ name }) => name === "history-sessions");

  if (!tool) {
    return yield* Effect.die(new Error("The hub doesn't offer history-sessions."));
  }

  const { isError, content, structuredContent } = yield* client.callTool({
    tool,
    arguments: { text },
  });

  if (isError) {
    const [reply] = content;

    const { reason } = yield* Schema.decodeEffect(Refused)(
      reply?.type === "text" ? reply.text : "",
    );

    return { refused: reason };
  }

  const { sessions } = yield* Schema.decodeUnknownEffect(Found)(structuredContent);

  return { links: sessions.map(({ link }) => link) };
});

export function findSessions(input: Search): Promise<{ refused?: string; links?: string[] }> {
  return Effect.runPromise(
    search(input).pipe(
      Effect.scoped,
      Effect.timeout("30 seconds"),
      Effect.provide(FetchHttpClient.layer),
    ),
  );
}
