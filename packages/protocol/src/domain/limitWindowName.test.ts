import { assert, test } from "ubqtest";

import { limitWindowName } from "./limitWindowName.ts";

test("a window is named by its length, and by its model when it covers only one", () => {
  const window = (minutes: number | null, name: string | null = null) =>
    limitWindowName({ minutes, name });

  assert.deepEqual(
    [window(300), window(10_080), window(43_200), window(10_080, "Heron"), window(null)],
    ["5 hours", "Week", "30 days", "Week, Heron", "Limit"],
  );
});
