import { Context } from "effect";
import { assert, test } from "ubqtest";

import { Access, DashboardRpcs } from "./rpcs.ts";

test("opens only the agreed RPCs to users, leaving every other one to admins", () => {
  const forUsers = [...DashboardRpcs.requests.values()]
    .flatMap((rpc) => (Context.get(rpc.annotations, Access) === "user" ? [rpc._tag] : []))
    .toSorted();

  assert.deepEqual(forUsers, [
    "Cancel",
    "ChangePassword",
    "DisconnectDevice",
    "LinkGithub",
    "ListConnectedDevices",
    "ReadDiskReadings",
    "ReadLibraryStorage",
    "ReadMachineReadings",
    "Refresh",
    "SetAvatar",
    "SetPreferences",
    "SetRepositoryLayout",
    "StartBatch",
    "StayPresent",
    "UpdateProfile",
    "WatchActivity",
    "WatchAlerts",
    "WatchBatch",
    "WatchChanges",
    "WatchFleet",
    "WatchGithubLogin",
    "WatchGridSessions",
    "WatchLiveReadings",
    "WatchLocalWork",
    "WatchProjects",
    "WatchPullRequests",
    "WatchRuns",
  ]);
});
