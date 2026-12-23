import { assert, test } from "ubqtest";

import { fleet, machine } from "../fleet/testFleet.ts";
import { amountFigure, amountText, describeCost, money, groupName } from "./usageLabels.ts";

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
