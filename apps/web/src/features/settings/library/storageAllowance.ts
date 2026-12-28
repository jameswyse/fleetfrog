import { formatBytes } from "#/ui/formatBytes.ts";

export const storageUsed = (bytes: number) =>
  bytes < 1_000_000_000 ? formatBytes(bytes) : (bytes / 1_000_000_000).toLocaleString() + " GB";

export function parseAllowance(input: string) {
  const value = input.trim();

  if (!value) {
    return null;
  }

  if (!/^(?:[0-9]+(?:\.[0-9]{0,9})?|\.[0-9]{1,9})$/u.test(value)) {
    return undefined;
  }

  const [whole = "", fraction = ""] = value.split(".");
  const bytes = Number(whole + fraction.padEnd(9, "0"));

  return Number.isSafeInteger(bytes) ? bytes : undefined;
}

export function allowanceInGb(bytes: number) {
  const digits = String(bytes).padStart(10, "0");
  const fraction = digits.slice(-9).replace(/0+$/u, "");
  const whole = digits.slice(0, -9);

  return fraction ? whole + "." + fraction : whole;
}

export const describeAllowance = (bytes: number | null) =>
  bytes === null ? "Unlimited" : allowanceInGb(bytes) + " GB";
