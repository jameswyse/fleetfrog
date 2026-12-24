import { Schema } from "effect";

export const savedPagesPath = "/library-pages";

export const largestPage = 16 * 1024 * 1024;

export const PageScripts = Schema.Literals(["none", "off", "on"]);
export type PageScripts = typeof PageScripts.Type;

export const SavedPage = Schema.TaggedUnion({
  Page: { address: Schema.String, scripts: PageScripts },
  NeedsHttps: {},
});
export type SavedPage = typeof SavedPage.Type;

export const pageSandbox = (scripts: PageScripts) => (scripts === "on" ? "allow-scripts" : "");
