import { Context } from "effect";
import { assert, test } from "ubqtest";

import { Changes } from "./changeTopic.ts";
import { ClientRpcs } from "./clientRpcs.ts";

test("open pages hear about every request except the agreed ones", () => {
  const quiet = [...ClientRpcs.requests.values()]
    .flatMap((rpc) => (Context.get(rpc.annotations, Changes).length === 0 ? [rpc._tag] : []))
    .toSorted();

  assert.deepEqual(quiet, [
    "Activity",
    "AddReference",
    "ApproveSignIn",
    "ArrangeGroups",
    "CancelLibrarySave",
    "CollectionCounts",
    "Conversation",
    "Correct",
    "Create",
    "DeleteGroup",
    "DownloadFromLibrary",
    "EditReference",
    "Event",
    "FailedCalls",
    "Guide",
    "LibraryCounts",
    "LibraryItem",
    "LibraryItems",
    "LibraryNeighbours",
    "LibraryStatus",
    "LibraryTrash",
    "Limits",
    "Link",
    "ListGrants",
    "MissingLibraryFiles",
    "Move",
    "OpenProblems",
    "Outline",
    "PlanLimits",
    "PromptSteps",
    "PromptTotals",
    "Purge",
    "PurgeCount",
    "ReadLibraryFile",
    "ReadMachines",
    "ReadProblems",
    "ReadProjects",
    "ReadRecords",
    "ReadRepositories",
    "RecentSessions",
    "RefreshLimits",
    "RemoveReference",
    "Rename",
    "RepositoriesWithoutProject",
    "ReviewSignIn",
    "SaveGroup",
    "Search",
    "Session",
    "SessionCounts",
    "SessionMatches",
    "Sessions",
    "SetAppearance",
    "ShowFromLibrary",
    "StartLibrarySave",
    "StartedTotals",
    "Timeline",
    "Unlink",
    "Usage",
    "WatchProjects",
  ]);
});
