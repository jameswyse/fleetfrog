import { assert, test } from "ubqtest";

import { repositoryTitle } from "./projectLabels.ts";

test("an untitled Azure DevOps repo is named after its decoded repo, not its project", () => {
  assert.equal(
    repositoryTitle({
      linkId: crypto.randomUUID(),
      key: "remote:ssh.dev.azure.com/v3/garden/team%20one/caf%c3%a9",
      revision: 1,
      purpose: "",
      copies: [],
    }),
    "café",
  );
});
