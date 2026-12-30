import { assert, test } from "ubqtest";

import { repository } from "../actions/testActionTargets.ts";
import { fleet, machine } from "../fleet/testFleet.ts";
import { amountFigure, amountText, describeCost, money, groupName } from "./usageLabels.ts";
import { roundedCosts } from "./usageView.ts";

test("a minimum cost never rounds up past what's known", () => {
  const alone = { withSubagents: false };

  const wholeDollars = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 0,
  });

  assert.equal(describeCost({ known: 3.556, complete: true }, alone), `About ${money(3.56)}`);
  assert.equal(describeCost({ known: 3.556, complete: false }, alone), `At least ${money(3.55)}`);
  assert.equal(describeCost({ known: 0.003, complete: false }, alone), `At least ${money(0)}`);
  assert.equal(amountText("cost", { value: 3.556, unpriced: 9 }), `At least ${money(3.55)}`);
  assert.equal(
    amountFigure("cost", { value: 1999.6, unpriced: 9 }, "compact"),
    wholeDollars.format(1999),
  );
});

test("Usage shows the machine's display name when the project directory hasn't loaded", () => {
  const named = { ...machine, info: { ...machine.info, prettyName: "Workshop" } };
  const names = { snapshot: null, fleet: { ...fleet, machines: [named] } };
  assert.equal(groupName("machine", machine.id, names), "Workshop");
});

test("an unfamiliar agent keeps its identity in Usage", () => {
  assert.equal(groupName("agent", "other-tool", { snapshot: null, fleet: null }), "other-tool");
});

test("a repository goes by its name in Repos, and one that isn't there by its full address or first commit", () => {
  const names = {
    snapshot: null,
    fleet: { ...fleet, repositories: [{ ...repository, label: "acme/shop" }] },
  };

  assert.equal(groupName("repository", repository.key, names), "acme/shop");
  assert.equal(
    groupName("repository", "remote:example.test/heron/orchard", names),
    "example.test/heron/orchard",
  );
  assert.equal(
    groupName("repository", "root:0123456789abcdef", names),
    "Local repository (0123456)",
  );
});

test("a positive share below one cent still reads as less than a cent", () => {
  assert.equal(amountText("cost", { value: 0.003, rounded: 0, unpriced: 0 }), "<$0.01");
});

test("minimums show whole cents even when their fractions add up to a cent", () => {
  const rows = [
    { value: 3.556123456, unpriced: 9 },
    { value: 1.004, unpriced: 1 },
  ];

  const costs = roundedCosts(rows, { value: 4.560123456, unpriced: 10 });

  assert.deepEqual(
    costs.map((cost) => amountText("cost", cost)),
    ["At least $3.55", "At least $1.00"],
  );
});
