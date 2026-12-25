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

  const four = [0, 1, 2, 3].flatMap(() => [15 * second, hour, 30 * second]);
  assert.equal(scaled(...four).waits.length, 4);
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

test("a prompt with many waits, or one that shortening would lengthen, keeps an even scale", () => {
  const manyWaits = Array.from({ length: 20 }, () => [minute, second]).flat();
  const shortest = [hour, hour, minute, ...Array.from({ length: 160 }, () => 15 * second)];

  assert.equal(scaled(...manyWaits).waits.length, 0);
  assert.equal(scaled(...shortest).waits.length, 0);
});

const ticksOf = (...lengths: ReadonlyArray<number>) => {
  const scale = scaled(...lengths);

  return elapsedTicks(scale).map(({ at, label }) => ({ label, place: placeOn(scale, at) }));
};

test("the axis names a time after a long wait, and never the same time twice", () => {
  const labels = ticksOf(20 * second, hour, 40 * second).map(({ label }) => label);

  assert(labels.length > 2);
  assert.equal(new Set(labels).size, labels.length);

  assert.deepEqual(
    ticksOf(0.1 * second, minute, 0.4 * second).map(({ place }) => place),
    [0, 1],
  );

  const short = ticksOf(0.98 * second, 0.07 * second, 0.35 * second).map(({ label }) => label);
  assert.equal(new Set(short).size, short.length);
});

test("the axis leaves room between its times", () => {
  const places = ticksOf(second, hour, 100 * second).map(({ place }) => place);

  assert(places.length > 2);
  assert(
    places.slice(1).every((place, index) => place - (places[index] ?? 0) >= 0.18),
    places.join(),
  );

  const [beforeTheEnd = 0, end] = ticksOf(5 * second, 181 * second, 115 * second)
    .map(({ place }) => place)
    .slice(-2);

  assert.equal(end, 1);
  assert(beforeTheEnd <= 0.5, `${beforeTheEnd}`);
});
