import { BlockList, isIP } from "node:net";

import { Context, Effect, Layer, Option } from "effect";
import { Headers } from "effect/http";

import { HubConfig } from "../hubConfig.ts";
import { fromServe } from "./serveSocket.ts";

import type { HttpServerRequest } from "effect/http";

function networks(proxies: ReadonlyArray<string>) {
  const list = new BlockList();

  for (const proxy of proxies) {
    const [address = "", prefix] = proxy.split("/");
    const family = isIP(address) === 4 ? "ipv4" : "ipv6";

    list.addSubnet(address, Number(prefix ?? (family === "ipv4" ? 32 : 128)), family);
  }

  return (address: string) =>
    isIP(address) !== 0 && list.check(address, isIP(address) === 4 ? "ipv4" : "ipv6");
}

export class VisitorAddress extends Context.Service<
  VisitorAddress,
  {
    readonly find: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<Option.Option<string>>;
  }
>()("fleetfrog/VisitorAddress") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const { trustedProxies } = yield* HubConfig;
      const isProxy = trustedProxies === null ? () => false : networks(trustedProxies);
      let suggested = false;

      return {
        find: Effect.fn("VisitorAddress.find")(function* (request) {
          const forwarded = Headers.get(request.headers, "x-forwarded-for").pipe(
            Option.map((addresses) => addresses.split(",").map((address) => address.trim())),
          );

          if (Option.isNone(forwarded)) {
            return request.remoteAddress;
          }

          const nearest = Option.fromUndefinedOr(
            forwarded.value.findLast((address) => !isProxy(address)) ?? forwarded.value[0],
          );

          if (fromServe(request)) {
            return nearest;
          }

          const sender = Option.getOrElse(request.remoteAddress, () => "");

          if (trustedProxies !== null) {
            return isProxy(sender) ? nearest : request.remoteAddress;
          }

          if (!suggested) {
            suggested = true;
            yield* Effect.logWarning(
              `${sender} said which address a visitor came from. If that's your proxy, set FLEETFROG_TRUSTED_PROXIES to its address, so the hub believes nobody else.`,
            );
          }

          return nearest;
        }),
      };
    }),
  );
}
