import { Schema } from "effect";

import { IconName } from "./machineIcon.ts";

export const iconHeader = "x-fleetfrog-icon-art";
export const iconVersion = "2";

export const SavedIcon = Schema.NullOr(
  Schema.Union([
    IconName,
    Schema.String.check(Schema.isPattern(/^(?:device|logo):[a-z0-9-]{1,64}$/u)),
    Schema.String.check(
      Schema.isMaxLength(32768),
      Schema.isPattern(
        /^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABA[A-Za-z0-9+/]+={0,2}$/u,
      ),
    ),
  ]),
);
