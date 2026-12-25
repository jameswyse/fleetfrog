import { Context, Equal, Layer } from "effect";

import { SetPrices, undatedModel, type PriceChange } from "@fleetfrog/protocol/domain/modelPrices";

import { JsonColumn } from "../persistence/database.ts";
import { storedSettings, type StoredSettings } from "./storedSettings.ts";

export class PriceStore extends Context.Service<
  PriceStore,
  StoredSettings<SetPrices, PriceChange>
>()("fleetfrog/PriceStore") {
  static readonly layer = Layer.effect(this)(
    storedSettings(
      "prices_json",
      JsonColumn(SetPrices),
      [],
      (current, { model: named, price }: PriceChange) => {
        const model = undatedModel(named);
        const others = current.filter((set) => set.model !== model);

        const next =
          price === null
            ? others
            : [...others, { model, ...price }].toSorted((a, b) => a.model.localeCompare(b.model));

        return Equal.equals(next, current) ? null : { next, applied: { model, price } };
      },
    ),
  );
}
