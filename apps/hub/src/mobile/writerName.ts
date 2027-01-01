import { agentNames } from "@fleetfrog/protocol/domain/agentNames";

import type { LibraryAuthor } from "@fleetfrog/protocol/library/libraryEntries";

export const writerName = ({ client, clientLabel, source, reportedOrigin }: LibraryAuthor) =>
  client === null
    ? null
    : source
      ? agentNames[source.tool]
      : (reportedOrigin?.app ?? clientLabel ?? "An agent");
