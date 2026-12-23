import { MinimumFigure } from "../../usage/AmountFigure.ts";
import { briefCost } from "./timelineLabels.ts";

import type { Html } from "effect/ui/html";

import type { ReplyStep } from "@fleetfrog/protocol/domain/history";

export function BriefCost<M>(h: Html.H<M>, cost: ReplyStep["cost"]) {
  const { figure, minimum } = briefCost(cost);

  return minimum ? MinimumFigure(h, figure) : figure;
}
