import { Effect, Schema } from "effect";

import { ContainerPage, ContainerQuery } from "@fleetfrog/protocol/domain/containers";

import { operation, requestResult } from "./operation.ts";

const encode = Schema.encodeSync(Schema.toCodecJson(ContainerPage));

export const containersList = operation(
  "containers-list",
  "read",
  [],
  "List Docker containers, images, volumes or networks across machines. Requires an admin's container access to all projects. Defaults to containers. Filter by machine ID, composeProject or status (running, unhealthy, exited, used or unused). Use nextOffset as offset for the next page. Check each machine's status and sampledAt before relying on a reading. Only Ready is current.",
  ContainerQuery,
  (client, query) => client("ReadContainers", query).pipe(requestResult, Effect.map(encode)),
);
