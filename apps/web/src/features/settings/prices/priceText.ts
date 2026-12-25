import type { SetPrice } from "@fleetfrog/protocol/domain/modelPrices";

const dollars = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  currencyDisplay: "narrowSymbol",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

const list = new Intl.ListFormat(undefined, { type: "conjunction" });

export const priceText = ({
  input,
  output,
  cacheRead,
  cacheWrite = null,
}: Omit<SetPrice, "model" | "cacheWrite"> & Partial<Pick<SetPrice, "cacheWrite">>) =>
  list.format([
    `${dollars.format(input)} for input`,
    `${dollars.format(output)} for output`,
    ...(cacheRead === null ? [] : [`${dollars.format(cacheRead)} for cache reads`]),
    ...(cacheWrite === null ? [] : [`${dollars.format(cacheWrite)} for cache writes`]),
  ]);
