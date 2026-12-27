import { writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "e2e";
import { Schema } from "effect";

import { fixturePaths, workingTreeChanges } from "../../tools/e2e/repositories.ts";
import { startSignInClient } from "../../tools/e2e/signInClient.ts";
import { button, testOwner } from "./testOwner.ts";

const Copies = Schema.Struct({
  revision: Schema.String,
  current: Schema.Array(
    Schema.Struct({
      machineId: Schema.String,
      path: Schema.String,
      repositoryKey: Schema.String,
    }),
  ),
});

const Receipt = Schema.Struct({
  applied: Schema.Literal("ApprovalRequested"),
  result: Schema.Struct({ requestId: Schema.String, link: Schema.String }),
});

const State = Schema.Struct({
  current: Schema.Array(Schema.Struct({ state: Schema.String })),
});

testOwner(
  "[deterministic] a client's discard runs only once its owner has reviewed and approved it",
  async ({ fleet, browser, screen }) => {
    const client = await startSignInClient(`${fleet.url}/mcp`, "Orchard notebook");

    try {
      await browser.goto(await client.requestSignIn());
      await screen.getByRole("checkbox", { name: "Allow repo and machine actions" }).check();
      await button(screen, "Allow access").click();
      await expect(screen.getByText("The client got its answer.")).toBeVisible();
      await client.finishSignIn();

      const { dirty } = fixturePaths(fleet.directory);
      const before = workingTreeChanges(dirty);

      const ask = async () => {
        const all = Schema.decodeUnknownSync(Copies)(
          await client.call("actions-list", { area: "fetch", target: "all" }),
        );

        const copy = all.current.find((item) => item.path === dirty);

        if (!copy) {
          throw new Error("The checkout with changes is missing.");
        }

        const target = copy.repositoryKey;

        const { revision } = Schema.decodeUnknownSync(Copies)(
          await client.call("actions-list", { area: "discard", target }),
        );

        const { result } = Schema.decodeUnknownSync(Receipt)(
          await client.call("actions-run", {
            action: "Discard",
            revision,
            input: {
              target,
              machineId: copy.machineId,
              path: copy.path,
              reason: "Start again from the last commit.",
            },
          }),
        );

        return result;
      };

      const stateOf = async (requestId: string) =>
        Schema.decodeUnknownSync(State)(
          await client.call("actions-list", { area: "requests", target: requestId }),
        ).current[0]?.state;

      const declined = await ask();
      expect(workingTreeChanges(dirty)).toBe(before);
      await browser.goto(declined.link);
      await expect(screen.getByText("1 file will be discarded")).toBeVisible();
      await expect(screen.getByText("Start again from the last commit.")).toBeVisible();
      await button(screen, "Decline").click();
      await expect(screen.getByRole("heading", { name: "Request declined" })).toBeVisible();
      expect(await stateOf(declined.requestId)).toBe("Declined");
      expect(workingTreeChanges(dirty)).toBe(before);

      const { requestId, link } = await ask();
      await browser.goto(link);
      await expect(screen.getByText("1 file will be discarded")).toBeVisible();
      writeFileSync(path.join(dirty, "notes.txt"), "Written after the client asked\n");
      await button(screen, "Show what changed").click({ timeout: 30_000 });
      await expect(screen.getByText("2 files will be discarded")).toBeVisible();
      await expect(screen.getByText(/1 file is new since Orchard notebook asked/)).toBeVisible();
      await button(screen, "Approve and discard").click();
      await expect(screen.getByText("The changes are in the Trash")).toBeVisible();
      expect(workingTreeChanges(dirty)).toBe("");
      expect(await stateOf(requestId)).toBe("Done");
    } finally {
      await client.close();
    }
  },
);
