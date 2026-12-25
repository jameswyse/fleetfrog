import { Schema } from "effect";

import { SearchText } from "./sessionQueries.ts";

export const AskedSearch = Schema.Struct({ text: SearchText, times: Schema.Int });
export type AskedSearch = typeof AskedSearch.Type;
