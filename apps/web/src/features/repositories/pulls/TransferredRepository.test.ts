import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { TransferredRepository } from "./TransferredRepository.ts";

test(
  "a new owner's GitHub clone URL produces a command for that repo only",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TransferredRepository, { path: "orchard/pump" });
      const field = HtmlLocator.role("textbox", { name: "New clone URL", hidden: true });

      const copy = HtmlLocator.role("button", {
        name: "Copy command for orchard/pump",
        hidden: true,
      });

      const link = HtmlLocator.role("link", { name: "orchard/pump on GitHub", hidden: true });

      assert.equal(play.root.get(link).attrs?.href, "https://github.com/orchard/pump");
      yield* play
        .expect(
          Locator.text(
            "After FleetFrog rescans, use Edit repo in each linked project to select the new GitHub path.",
          ),
        )
        .toExist();
      yield* play.expect(copy).toBeAbsent();

      for (const url of [
        "https://github.com/Garden/valve.git",
        "git@github.com:garden/pump.git",
        "ssh://git@github.com/garden/pump.git",
      ]) {
        yield* play.type(field, url);
        yield* play.expect(Locator.text(`git remote set-url origin ${url}`)).toExist();
        yield* play.expect(copy).toExist();
      }

      for (const url of [
        "https://github.com/ORCHARD/pump.git",
        "https://elsewhere.test/garden/pump",
        "https://github.com/garden/pump && echo nope",
        "git@github.com:garden/pump/extra",
      ]) {
        yield* play.type(field, url);
        yield* play.expect(copy).toBeAbsent();
        yield* play
          .expect(Locator.text("Paste the new owner's HTTPS or SSH clone URL from GitHub."))
          .toExist();
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
