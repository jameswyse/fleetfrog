import { assert, test } from "ubqtest";

import { AgentFeature, supports, supportsOperation, supportsPermission } from "./agentFeature.ts";
import { AgentPermission } from "./agentSettings.ts";

const machine = (supported?: ReadonlyArray<string>) => ({
  info: supported === undefined ? {} : { supports: supported },
});

const featuresOf = (supported?: ReadonlyArray<string>) =>
  AgentFeature.literals.filter((feature) => supports(machine(supported), feature));

test("an agent from before agents said what they support has every feature that existed then", () => {
  assert.deepEqual(featuresOf(), [
    "repositories",
    "sessions",
    "containers",
    "disk-use",
    "files",
    "updates",
    "permissions",
  ]);
});

test("an agent that says what it supports has only that, and names from newer agents are ignored", () => {
  assert.deepEqual(featuresOf([]), []);
  assert.deepEqual(featuresOf(["containers", "time-travel"]), ["containers"]);
});

test("a permission is offered only when the agent keeps permissions and has the feature it controls", () => {
  const permissionsOf = (supported?: ReadonlyArray<string>) =>
    AgentPermission.literals.filter((tier) => supportsPermission(machine(supported), tier));

  assert.deepEqual(permissionsOf(), [...AgentPermission.literals]);
  assert.deepEqual(permissionsOf([]), []);
  assert.deepEqual(permissionsOf(["updates"]), []);
  assert.deepEqual(permissionsOf(["permissions", "repositories", "files"]), [
    "repositories",
    "git",
    "cleanup",
    "send",
    "receive",
    "t3-projects",
    "skills",
    "library-folders",
  ]);

  assert.equal(supportsOperation(machine([]), { _tag: "Folders" }), false);
  assert.equal(supportsOperation(machine(["updates"]), { _tag: "Folders" }), false);
  assert.equal(supportsOperation(machine(["permissions", "files"]), { _tag: "Folders" }), true);
});
