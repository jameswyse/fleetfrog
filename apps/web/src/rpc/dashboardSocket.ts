import { Cause, Deferred, Effect, Layer, Predicate } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

export function isSchemaMismatch(cause: Cause.Cause<unknown>) {
  return cause.reasons.some((reason) => {
    if (Cause.isFailReason(reason)) {
      return Predicate.isTagged(reason.error, "SchemaError");
    }

    return Cause.isDieReason(reason) && Predicate.isTagged(reason.defect, "SchemaError");
  });
}

export const dashboardSocket = Effect.gen(function* () {
  const opened = yield* Deferred.make<void>();
  const dropped = yield* Deferred.make<void>();
  const url = new URL("/rpc", window.location.href);

  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  const context = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(Socket.layerWebSocket(url.href)),
      Layer.provide([
        Socket.layerWebSocketConstructorGlobal,
        RpcSerialization.layerJson,
        Layer.succeed(RpcClient.ConnectionHooks)({
          onConnect: Deferred.succeed(opened, undefined).pipe(Effect.asVoid),
          onDisconnect: Deferred.succeed(dropped, undefined).pipe(Effect.asVoid),
        }),
      ]),
    ),
  );

  const connected = yield* RpcClient.make(DashboardRpcs).pipe(Effect.provideContext(context));

  return { connected, opened, dropped };
});
