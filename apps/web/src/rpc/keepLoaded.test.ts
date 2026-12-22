import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { assert, test } from "ubqtest";

import { Denied, ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { keepLoadedPages } from "./keepLoaded.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";

const withFailedPage = (error: ClientError) =>
  keepLoadedPages<
    {
      readonly pages: ReadonlyArray<string>;
      readonly more: { _tag: "Failed"; error: ClientError };
    },
    ClientError
  >(AsyncResult.success({ pages: ["private"], more: { _tag: "Failed", error } }), () => true);

test("pages go when the hub refuses the next one, and stay when it only fails", () => {
  const refused = withFailedPage(new Denied());
  assert(AsyncResult.isFailure(refused));
  assert(Option.isNone(AsyncResult.value(refused)));

  assert(AsyncResult.isSuccess(withFailedPage(new ProjectsUnavailable())));
});
