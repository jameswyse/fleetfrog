import { Schema } from "effect";
import { Router } from "effect/ui";
import { assert } from "ubqtest";

import type { AppRoute } from "./routes.ts";

const SearchPatch = Schema.Struct({
  history: Schema.Literals(["push", "replace"]),
  patch: Schema.Record(Schema.String, Schema.Unknown),
});

export function patchedRoute<Route extends AppRoute>(
  routes: Schema.Codec<Route, unknown>,
  route: Route,
  pending: ReadonlyArray<{ readonly command: { readonly name: string; readonly args: unknown } }>,
) {
  const navigation = pending.find(({ command }) => command.name === Router.PatchSearch.key);
  assert(navigation, "Expected a pending change to the URL");
  const { history, patch } = Schema.decodeUnknownSync(SearchPatch)(navigation.command.args);

  const search = Object.fromEntries(
    Object.entries({ ...route.search, ...patch }).filter(([, value]) => value !== undefined),
  );

  return { history, route: Schema.decodeUnknownSync(Schema.toType(routes))({ ...route, search }) };
}
