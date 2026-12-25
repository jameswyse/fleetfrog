import type { SetPrice } from "@fleetfrog/protocol/domain/modelPrices";

const dollars = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  currencyDisplay: "narrowSymbol",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

export const priceText = ({ input, output }: Pick<SetPrice, "input" | "output">) =>
  `${dollars.format(input)} for input and ${dollars.format(output)} for output`;
