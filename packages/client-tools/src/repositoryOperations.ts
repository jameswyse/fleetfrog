import { Effect, Schema } from "effect";

import { machineFilter, operation, requestResult } from "./operation.ts";

export const repositoryOperations = [
  operation(
    "repos-list",
    "read",
    [],
    "List repositories and working copies, including clean ones. Filter by repository key or machine ID. Each main copy lists its unpushed branch names when known. See repos-local for unfinished work.",
    Schema.Struct({ repo: Schema.optionalKey(Schema.String), machine: machineFilter }),
    (client, { repo, machine }) =>
      client("ReadRepositories", {}).pipe(
        requestResult,
        Effect.map((all) => ({
          repositories: all
            .filter(({ key }) => repo === undefined || key === repo)
            .map((repository) => ({
              ...repository,
              copies: repository.copies.filter(
                ({ machineId }) => machine === undefined || machineId === machine,
              ),
            }))
            .filter(({ copies }) => copies.length > 0),
        })),
      ),
  ),
] as const;
