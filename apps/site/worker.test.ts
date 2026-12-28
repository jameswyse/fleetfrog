import { DatabaseSync } from "node:sqlite";

import { assert, fakeClock, test } from "ubqtest";

import site from "./package.json" with { type: "json" };
import worker, { HubChecks } from "./worker.ts";

const latest = "https://fleetfrog.dev/api/releases/latest";

function startSite(counting: "Working" | "Broken" | "Absent" = "Working") {
  const database = new DatabaseSync(":memory:");
  const outcomes: Array<Promise<string>> = [];

  const startCounting = () =>
    new HubChecks({
      storage: {
        sql: {
          exec: (sql, ...values) => {
            if (counting === "Broken") {
              throw new Error("Exceeded allowed rows written in Durable Objects free tier.");
            }

            return database.prepare(sql).run(...values);
          },
        },
      },
    });

  const env = {
    ASSETS: { fetch: () => Promise.reject(new Error("The check asked for a page.")) },
    ...(counting !== "Absent" && {
      HUB_CHECKS: {
        getByName: () => ({
          fetch: async (url: string, init: RequestInit) =>
            startCounting().fetch(new Request(url, init)),
        }),
      },
    }),
  };

  const ask = async (init?: RequestInit) => {
    const response = await worker.fetch(new Request(latest, init), env, {
      waitUntil: (work) =>
        outcomes.push(
          work.then(
            () => "Counted",
            () => "Failed",
          ),
        ),
    });

    await Promise.all(outcomes);

    return response;
  };

  const check = (body: unknown) => {
    const text = JSON.stringify(body);

    return ask({ method: "POST", body: text, headers: { "content-length": String(text.length) } });
  };

  return {
    ask,
    check,
    outcomes: () => Promise.all(outcomes),
    counted: () => database.prepare("select * from hub_checks order by version, age").all(),
  };
}

const hub = { version: "1.4.0", age: "older", firstThisWeek: true, firstThisMonth: false };

test("daily checks add up by version and age, with nothing else kept", async () => {
  fakeClock({ now: Date.parse("2026-03-12T23:59:00Z") });
  const { check, counted } = startSite();
  const day = "2026-03-12";

  await check(hub);
  await check({ ...hub, firstThisWeek: false });
  await check({ ...hub, version: "1.3.0", age: "first-week", firstThisMonth: true });

  assert.deepEqual(
    counted().map((row) => ({ ...row })),
    [
      {
        day,
        version: "1.3.0",
        age: "first-week",
        hubs: 1,
        first_this_week: 1,
        first_this_month: 1,
      },
      { day, version: "1.4.0", age: "older", hubs: 2, first_this_week: 1, first_this_month: 0 },
    ],
  );
});

test("the button's check gets the latest release without being counted", async () => {
  const { ask, outcomes } = startSite();
  const response = await ask();

  assert.deepEqual(await response.json(), { version: site.version });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await outcomes(), []);
});

test("a check it can't read still gets the latest release, but isn't counted", async () => {
  const { check, outcomes } = startSite();

  for (const body of [
    null,
    {},
    { ...hub, version: "1.4.0'; drop table hub_checks" },
    { ...hub, age: "42 days" },
    { ...hub, firstThisWeek: 1 },
    { ...hub, note: "x".repeat(500) },
  ]) {
    assert.deepEqual(await (await check(body)).json(), { version: site.version });
  }

  assert.deepEqual(await outcomes(), []);
});

test("a hub still gets the latest release when the count fails or a preview has none", async () => {
  const broken = startSite("Broken");
  assert.deepEqual(await (await broken.check(hub)).json(), { version: site.version });
  assert.deepEqual(await broken.outcomes(), ["Failed"]);

  const preview = startSite("Absent");
  assert.deepEqual(await (await preview.check(hub)).json(), { version: site.version });
  assert.deepEqual(await preview.outcomes(), []);
});
