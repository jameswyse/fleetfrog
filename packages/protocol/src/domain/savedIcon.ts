import { Schema } from "effect";

import { devices, logos } from "./iconCatalogue.ts";
import { IconName } from "./machineIcon.ts";

export const iconHeader = "x-fleetfrog-icon-art";

export const artNames = [
  ...Object.keys(devices).map((name) => "device:" + name),
  ...Object.keys(logos).map((name) => "logo:" + name),
];

export const SavedIcon = Schema.NullOr(
  Schema.Union([
    IconName,
    Schema.Literals(artNames),
    Schema.String.check(
      Schema.isMaxLength(32768),
      Schema.isPattern(
        /^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABA[A-Za-z0-9+/]+={0,2}$/u,
      ),
    ),
  ]),
);
