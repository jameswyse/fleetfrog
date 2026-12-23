import { Redacted, Schema } from "effect";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";

import { markdownViews } from "../markdown/markdownViews.ts";
import { revealMatch } from "./revealMatch.ts";
import { SearchText } from "./sessionQueries.ts";

export const FormattedReply = Html.component({
  name: "FormattedReply",
  props: Schema.Struct({ body: Schema.String, text: SearchText, wanted: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { body, text, wanted } = h.props;
    const { document } = MarkdownParser.parseMarkdownLenient(body, { islands: {} });
    const phrase = Redacted.value(text).trim();

    return Markdown.view(h, document, { views: markdownViews(phrase) })
      .onMount(revealMatch({ wanted }))
      .attr("dir", "auto")
      .class("space-y-3 wrap-break-word [&>:is(p,ul,ol,h4,h5,h6,blockquote)]:max-w-prose");
  },
});
