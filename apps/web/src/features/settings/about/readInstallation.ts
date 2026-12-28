import { Query } from "effect/ui";

import { HubUnread, readFromHub } from "#/rpc/readFromHub.ts";
import { Installation } from "@fleetfrog/protocol/dashboard/rpcs";

export class ReadInstallation extends Query.Service<ReadInstallation>()("web/ReadInstallation", {
  args: {},
  success: Installation,
  error: HubUnread,
  staleTime: "1 minute",
  refetchInterval: "1 minute",
}) {
  static readonly layer = this.toLayer(() => readFromHub((client) => client.ReadInstallation()));
}
