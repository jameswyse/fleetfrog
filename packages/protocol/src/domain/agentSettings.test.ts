import { assert, test } from "ubqtest";

import { foldersOpenedBy, settingProblem } from "./agentSettings.ts";

import type { AgentCapabilities } from "./action.ts";

const managed = (shows: boolean, hasLibrary?: boolean): AgentCapabilities => ({
  allowedTiers: ["management"],
  policyReadable: true,
  updatesItself: true,
  permissions: { "library-folders": shows },
  settings: {
    revision: "one",
    hasSend: false,
    hasReceive: false,
    ...(hasLibrary && { hasLibrary }),
  },
});

const turnOn = { _tag: "Permission", tier: "library-folders", allow: true } as const;
const show = { _tag: "ShowInLibrary", path: "/home/kit/Garden" } as const;

test("showing folders in the Library can't be turned on before a folder is chosen", () => {
  assert.equal(
    settingProblem(managed(false), "one", turnOn),
    "Choose a folder to show first, under Folders.",
  );
  assert.equal(settingProblem(managed(false, true), "one", turnOn), null);
  assert.equal(settingProblem(managed(false), "one", show), null);
});

test("a change that turns on showing folders opens the whole saved list", () => {
  assert.deepEqual(foldersOpenedBy(turnOn, managed(false, true)), { list: "library" });
  assert.deepEqual(foldersOpenedBy(show, managed(false, true)), {
    list: "library",
    added: "/home/kit/Garden",
  });
  assert.equal(foldersOpenedBy(show, managed(true, true)), undefined);
  assert.equal(foldersOpenedBy({ ...turnOn, allow: false }, managed(true, true)), undefined);
  assert.deepEqual(foldersOpenedBy({ ...turnOn, tier: "send" }, managed(false)), { list: "send" });
});
