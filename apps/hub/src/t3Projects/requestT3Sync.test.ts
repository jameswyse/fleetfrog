import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { describeT3Problems } from "./requestT3Sync.ts";

import type { T3ChangeNotMade } from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

const machineId = MachineId.make("2b1b0f64-6c36-4f7c-8c39-6d9f3f1ad001");

const cannotOpen = (path: string): T3ChangeNotMade => ({ _tag: "FolderUnavailable", path });

const describe = (...reasons: readonly T3ChangeNotMade[]) =>
  describeT3Problems(
    [
      {
        machineId,
        result: {
          _tag: "Updated",
          notMade: reasons.map((reason, index) => ({ key: String(index), reason })),
          stopped: null,
        },
      },
    ],
    [{ machineId, label: "Birch" }],
  );

const web = cannotOpen("/mnt/code/orchard-web");

test("a result names the folder the agent couldn't open and counts any others", () => {
  assert.equal(
    describe(web),
    "Birch: 1 change wasn't made, because the agent couldn't open /mnt/code/orchard-web.",
  );
  assert.equal(
    describe(web, web, cannotOpen("/mnt/code/orchard-api"), cannotOpen("/mnt/code/orchard-docs")),
    "Birch: 4 changes weren't made, because the agent couldn't open /mnt/code/orchard-web and 2 other folders.",
  );
});

test("a folder's hidden characters show in the result", () => {
  assert.equal(
    describe(cannotOpen("/mnt/\u{202E}code")),
    "Birch: 1 change wasn't made, because the agent couldn't open /mnt/\u{FFFD}code.",
  );
});

test("only changes that may have been made are called unconfirmed", () => {
  assert.equal(
    describe({ _tag: "ProjectChanged" }, { _tag: "Unfinished" }),
    "Birch: 1 change wasn't made, because the projects changed in the meantime. 1 change wasn't made. Update the FleetFrog agent to archive projects with unfinished threads.",
  );
  assert.equal(
    describe(web, { _tag: "Unfinished" }, { _tag: "NotReached" }, { _tag: "PictureNotSaved" }),
    "Birch: 1 change wasn't made, because the agent couldn't open /mnt/code/orchard-web. 1 change wasn't made. Update the FleetFrog agent to archive projects with unfinished threads. FleetFrog couldn't confirm 2 changes.",
  );
  assert.equal(describe(), null);
});
