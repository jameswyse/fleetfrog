import { Context, Duration, Effect, Layer } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { LibraryFolderReply } from "@fleetfrog/protocol/domain/libraryFolder";

import { AgentSessions } from "./agentSessions.ts";
import { makeAgentQueries } from "./makeAgentQueries.ts";

import type { LibraryFolderRequest } from "@fleetfrog/protocol/domain/libraryFolder";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export type LibraryFolderAnswer =
  | LibraryFolderReply
  | { readonly _tag: "Offline" }
  | { readonly _tag: "Outdated" };

const unreadable = () => LibraryFolderReply.cases.Failed.make({ problem: "Unreadable" });

export class LibraryFolderRequests extends Context.Service<
  LibraryFolderRequests,
  {
    readonly read: (
      machineId: MachineId,
      request: LibraryFolderRequest,
    ) => Effect.Effect<LibraryFolderAnswer>;
    readonly answer: (answer: {
      readonly machineId: MachineId;
      readonly requestId: string;
      readonly reply: LibraryFolderReply;
    }) => Effect.Effect<void>;
  }
>()("fleetfrog/LibraryFolderRequests") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sessions = yield* AgentSessions;

      const queries = makeAgentQueries<LibraryFolderAnswer>({
        timeout: Duration.seconds(20),
        onTimeout: unreadable,
        unanswered: () => ({ _tag: "Offline" }),
      });

      return {
        read: Effect.fn("LibraryFolderRequests.read")(function* (machineId, request) {
          const agent = (yield* sessions.online).get(machineId);

          if (agent && agent.capabilities.permissions?.["library-folders"] === undefined) {
            return { _tag: "Outdated" };
          }

          return yield* queries.ask(machineId, (requestId) =>
            sessions.send(
              machineId,
              HubCommand.cases.ReadLibraryFolder.make({ requestId, request }),
              agent?.since,
            ),
          );
        }),
        answer: Effect.fn("LibraryFolderRequests.answer")(({ machineId, requestId, reply }) =>
          queries.answer({ machineId, requestId, value: reply }),
        ),
      };
    }),
  );
}
