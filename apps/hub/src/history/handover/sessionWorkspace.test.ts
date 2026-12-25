import { assert, test } from "ubqtest";

import { describeWork } from "./sessionWorkspace.ts";

const place = {
  machine: "Shed",
  online: true,
  path: "/code/orchard",
  branch: "feat/pump",
};

const clean = { uncommitted: 0, conflicts: 0, operation: null, ahead: 0, behind: 0 };

test("work that was committed and pushed isn't reported as held by one machine", () => {
  assert.equal(
    describeWork(place, clean),
    "Nothing was uncommitted or unpushed in /code/orchard on Shed.",
  );
});

test("uncommitted work on an offline machine says it can't be copied yet", () => {
  assert.equal(
    describeWork({ ...place, online: false }, { ...clean, uncommitted: 1, ahead: 2 }),
    "This work exists only in /code/orchard on Shed: 1 uncommitted change and 2 unpushed commits on feat/pump. Shed is offline, so it can't be copied from there until the machine is back.",
  );
});

test("commits whose pushed state is unknown aren't reported as pushed", () => {
  assert.equal(
    describeWork(place, { ...clean, ahead: null }),
    "Nothing was uncommitted in /code/orchard on Shed. FleetFrog can't tell whether its commits have been pushed.",
  );
});

test("a folder whose Git state couldn't be read isn't reported as clean", () => {
  assert.equal(
    describeWork(place, null),
    "FleetFrog couldn't read the Git state of /code/orchard on Shed, so there may be work only there.",
  );
});
