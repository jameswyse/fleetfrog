import { DateTime } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, fakeClock, test } from "ubqtest";

import { OnlineUptime } from "./OnlineUptime.ts";

test("the uptime has a duration before the clock query answers", () => {
  const now = 100 * 60_000;
  fakeClock({ now });

  const uptime = 90 * 60_000;
  const bootedAt = DateTime.makeUnsafe(now - uptime);
  const scene = HtmlScene.start(OnlineUptime, { bootedAt });
  const duration = Locator.tag("span");

  const hours = new Intl.NumberFormat(undefined, {
    style: "unit",
    unit: "hour",
    unitDisplay: "short",
  });

  const minutes = new Intl.NumberFormat(undefined, {
    style: "unit",
    unit: "minute",
    unitDisplay: "short",
  });

  assert.equal(Locator.textOf(scene.get(duration)), `${hours.format(1)} ${minutes.format(30)}`);

  const updated = scene.loaded("now", now + 60_000);
  assert.equal(Locator.textOf(updated.get(duration)), `${hours.format(1)} ${minutes.format(31)}`);
});
