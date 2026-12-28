import { Schema } from "effect";

export const savedPagesPath = "/library-pages";

export const largestPage = 16 * 1024 * 1024;

export const PageScripts = Schema.Literals(["none", "off", "on"]);
export type PageScripts = typeof PageScripts.Type;

export const PageTarget = Schema.Struct({ item: Schema.String, owner: Schema.String });

export const SavedPage = Schema.TaggedUnion({
  Page: { address: Schema.String, scripts: PageScripts, storage: Schema.optionalKey(PageTarget) },
  NeedsHttps: {},
});
export type SavedPage = typeof SavedPage.Type;

export const pageSandbox = (scripts: PageScripts) => (scripts === "on" ? "allow-scripts" : "");
