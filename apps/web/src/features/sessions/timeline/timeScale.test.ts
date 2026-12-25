import { assert, test } from "ubqtest";

import { elapsedTicks } from "./axisTicks.ts";
import { placeOn, shortenWaits } from "./timeScale.ts";

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;

const oneAfterAnother = (...lengths: ReadonlyArray<number>) => {
  let start = 0;

  return lengths.map((length) => {
    const step = { start, end: start + length };
    start += length;

    return step;
  });
};

const scaled = (...lengths: ReadonlyArray<number>) =>
  shortenWaits(
    oneAfterAnother(...lengths),
    lengths.reduce((total, length) => total + length, 0),
  );

const widthsOf = (...lengths: ReadonlyArray<number>) => {
  const scale = scaled(...lengths);

  return oneAfterAnother(...lengths).map(
    ({ start, end }) => placeOn(scale, end) - placeOn(scale, start),
  );
};

test("an hour-long command leaves the steps around it wide enough to compare", () => {
  const [first = 0, wait = 0, last = 0] = widthsOf(20 * second, hour, 40 * second);

  assert(first > 0.15, `${first}`);
  assert(wait < 0.5, `${wait}`);
  assert(Math.abs(last - 2 * first) < 0.001);
  assert(Math.abs(first + wait + last - 1) < 0.001);
});

test("several long waits are all shortened, wherever they fall", () => {
  const scale = scaled(20 * minute, 30 * second, 25 * minute, 20 * second, 40 * minute);

  assert.deepEqual(
    scale.waits.map(({ start }) => start),
    [0, 20.5 * minute, 45 * minute + 50 * second],
  );
});

test("a timeline keeps an even scale unless long waits take most of it", () => {
  assert.equal(scaled(10 * second, 20 * second, 40 * second, 30 * second).waits.length, 0);
  assert.equal(scaled(hour).waits.length, 0);
  assert.equal(scaled(hour, hour, hour).waits.length, 0);
});

test("a long command isn't a wait while other steps run beside it", () => {
  const beside = oneAfterAnother(...Array.from({ length: 30 }, () => 2 * minute));

  assert.equal(shortenWaits([{ start: 0, end: hour }, ...beside], hour).waits.length, 0);
});

test("the axis names times outside the waits, without crowding them", () => {
  const scale = scaled(20 * second, hour, 40 * second);
  const ticks = elapsedTicks(scale);

  assert.deepEqual(
    ticks.map(({ at }) => at > 20 * second && at < hour + 20 * second),
    ticks.map(() => false),
  );
  assert(ticks.some(({ at }) => at >= hour + 20 * second));
});
