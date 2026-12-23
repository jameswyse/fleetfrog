import { DateTime } from "effect";

export const describeTime = (time: DateTime.Utc) =>
  `${DateTime.formatIso(time).slice(0, 16).replace("T", " ")} UTC`;
