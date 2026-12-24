import { Schema } from "effect";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";

import { Count } from "@fleetfrog/protocol/domain/count";

import { markdownViews } from "../markdown/markdownViews.ts";
import { findIn } from "./highlighted.ts";
import { revealMatch } from "./revealMatch.ts";
import { SearchText } from "./sessionQueries.ts";

export const FormattedReply = Html.component({
  name: "FormattedReply",
  props: Schema.Struct({
    body: Schema.String,
    text: SearchText,
    match: Schema.NullOr(Count),
    wanted: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { body, text, match, wanted } = h.props;
    const { document } = MarkdownParser.parseMarkdownLenient(body, { islands: {} });
    const { phrase, current } = findIn(body, { text, match });

    return Markdown.view(h, document, { views: markdownViews(phrase) })
      .onMount(revealMatch({ wanted, text, current }))
      .attr("dir", "auto")
      .class("space-y-3 wrap-break-word [&>:is(p,ul,ol,h4,h5,h6,blockquote)]:max-w-prose");
  },
});
