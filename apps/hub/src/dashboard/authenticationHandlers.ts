import { Effect, Stream, SubscriptionRef } from "effect";

import { AuthenticationRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { prepareProvider, prepareProviderIcon } from "../auth/changeProvider.ts";
import { confirmSignedInAdmin } from "../auth/confirmSignedInAdmin.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { ProviderIconStore } from "../auth/providerIconStore.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { dashboardActor } from "./dashboardActor.ts";

export const AuthenticationHandlers = AuthenticationRpcs.toLayer(
  Effect.gen(function* () {
    const auth = yield* AuthSettingsStore;
    const sessions = yield* DashboardSessions;
    const buttonIcon = yield* ProviderIconStore;
    const audit = yield* AuditLog;
    const prepare = yield* prepareProvider;
    const iconChange = yield* prepareProviderIcon;

    return {
      WatchAuthSettings: () =>
        Stream.zipLatest(auth.watch, SubscriptionRef.changes(buttonIcon.current)).pipe(
          Stream.map(([settings, icon]) => ({ ...settings, icon })),
        ),

      SetOidcSettings: ({ patch }, { headers }) =>
        prepare(patch, confirmSignedInAdmin(sessions, headers), (event) =>
          dashboardActor.pipe(Effect.flatMap((by) => audit.record(event, by))),
        ).pipe(
          Effect.flatMap((action) => action.save),
          rpcStorage,
        ),
      SetProviderIcon: ({ icon }) =>
        iconChange(icon).pipe(
          Effect.flatMap((action) => action.save),
          rpcStorage,
        ),
      SetGravatar: ({ enabled }) =>
        auth.update((latest) => ({ ...latest, gravatar: enabled })).pipe(rpcStorage),
    };
  }),
);
