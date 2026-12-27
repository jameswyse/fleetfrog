import { Schema } from "effect";
import { Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import {
  OpenProblems,
  ProjectProblem,
  RankedProblems,
  ProjectRecord,
  RecordTarget,
} from "@fleetfrog/protocol/projects";

export const recordsOf = { owner: Schema.String, projectId: RecordTarget.fields.projectId };

const options = {
  args: recordsOf,
  error: ClientError,
  ...pushed,
  refetchInterval: "30 seconds",
  idleTimeToLive: "30 seconds",
  reactivityKeys: () => ["saves"] as const,
} as const;

export class ReadRecords extends Query.Service<ReadRecords>()("Projects/records", {
  ...options,
  success: Schema.Array(ProjectRecord),
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, projectId }) =>
      OwnerClient.use((api) =>
        api.request(owner, (client) => client("ReadRecords", { projectId, earlier: true })),
      ),
    ),
  );
}

export class ReadProblems extends Query.Service<ReadProblems>()("Projects/problems", {
  ...options,
  success: Schema.Array(ProjectProblem),
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, projectId }) =>
      OwnerClient.use((api) =>
        api.request(owner, (client) => client("ReadProblems", { projectId })),
      ),
    ),
  );
}

export class CountOpenProblems extends Query.Service<CountOpenProblems>()("Projects/openProblems", {
  ...options,
  ...pushed,
  args: { owner: Schema.String },
  success: OpenProblems,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) =>
      OwnerClient.use((api) => api.request(owner, (client) => client("OpenProblems", {}))),
    ),
  );
}

export class ReadRankedProblems extends Query.Service<ReadRankedProblems>()(
  "Projects/rankedProblems",
  {
    ...options,
    args: { owner: Schema.String },
    success: RankedProblems,
  },
) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) =>
      OwnerClient.use((api) =>
        api.request(owner, (client) => client("RankedProblems", { limit: 5 })),
      ),
    ),
  );
}
