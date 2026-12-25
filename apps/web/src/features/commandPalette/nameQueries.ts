import { Effect, Redacted, Schema } from "effect";
import { Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { FoundNames, NamesRead } from "@fleetfrog/protocol/dashboard/foundNames";

import { SearchText } from "../sessions/sessionQueries.ts";

const AnsweredNames = Schema.Struct({ ...FoundNames.fields, text: SearchText });

export class FindNames extends Query.Service<FindNames>()("CommandPalette/find", {
  args: { owner: Schema.String, text: SearchText },
  success: AnsweredNames,
  error: ClientError,
  staleTime: "30 seconds",
  idleTimeToLive: "1 minute",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, text }) =>
          api
            .request(owner, (client) => client("FindNames", { text: Redacted.value(text) }))
            .pipe(Effect.map((found) => ({ ...found, text }))),
    ),
  );
}

export class ReadNames extends Query.Service<ReadNames>()("CommandPalette/read", {
  args: { owner: Schema.String, ...NamesRead.Known.fields },
  success: FoundNames,
  error: ClientError,
  staleTime: 0,
  idleTimeToLive: "10 minutes",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, ...known }) =>
          api.request(owner, (client) => client("ReadNames", known)),
    ),
  );
}
