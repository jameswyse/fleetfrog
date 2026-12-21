import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { defaultPollingSettings, PollingSettings } from "@fleetfrog/protocol/domain/polling";
import { defaultIntegrationSettings, IntegrationSettings } from "@fleetfrog/protocol/domain/t3Code";

import { JsonColumn } from "../persistence/database.ts";
import { storedSettings, type StoredSettings } from "./storedSettings.ts";

const IntegrationsJson = JsonColumn(IntegrationSettings);
const encodeIntegrations = Schema.encodeSync(IntegrationsJson);
const encodePolling = Schema.encodeSync(JsonColumn(PollingSettings));

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ integrations_json: Schema.NullOr(IntegrationsJson) })),
);

export class IntegrationsStore extends Context.Service<
  IntegrationsStore,
  StoredSettings<IntegrationSettings>
>()("fleetfrog/IntegrationsStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const [stored] = yield* sql`select integrations_json from settings where id = 1`.pipe(
        Effect.flatMap(decodeRows),
      );

      return yield* storedSettings(
        stored?.integrations_json ?? defaultIntegrationSettings,
        (integrations) =>
          sql`insert into settings ${sql.insert({
            id: 1,
            polling_json: encodePolling(defaultPollingSettings),
            integrations_json: encodeIntegrations(integrations),
          })} on conflict (id) do update set integrations_json = excluded.integrations_json`,
      );
    }),
  );
}
