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
    "Delete",
    "DeleteGroup",
    "DownloadFromLibrary",
    "EditReference",
    "Event",
    "FailedCalls",
    "FindNames",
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
    "OpenProblems",
    "Outline",
    "PlanLimits",
    "PromptSteps",
    "PromptTotals",
    "PurgeCount",
    "ReadLibraryFile",
    "ReadMachines",
    "ReadNames",
    "ReadProblems",
    "ReadProjects",
    "ReadRecords",
    "ReadRepositories",
    "RecentSessions",
    "RemoveReference",
    "Rename",
    "RepositoriesWithoutProject",
    "ReviewSignIn",
    "SaveGroup",
    "Search",
    "Session",
    "SessionCounts",
    "SessionMatches",
    "SessionVersions",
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
