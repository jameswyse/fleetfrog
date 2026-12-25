import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { drawMarkdown } from "../markdown/drawMarkdown.ts";
import { followLinks } from "../markdown/followLinks.ts";
import { readMarkdown } from "../markdown/readMarkdown.ts";
import { countingHighlighter, findIn, recordedText } from "./highlighted.ts";
import { revealMatch } from "./revealMatch.ts";
import { FoundText, SearchText } from "./sessionQueries.ts";

const characterCode = /&#?\w+;/;

export const FormattedReply = Html.component({
  name: "FormattedReply",
  props: Schema.Struct({
    body: Schema.String,
    text: SearchText,
    match: Schema.NullOr(FoundText),
    wanted: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { body, text, match, wanted } = h.props;
    const { phrase, matches, current } = findIn(body, { text, match });
    const highlighter = countingHighlighter(phrase);

    const formatted = drawMarkdown(h, readMarkdown(body), { highlighter, anchor: h.id("reply") })
      .attr("dir", "auto")
      .class(
        "space-y-3 wrap-break-word [&>:is(p,ul,ol,h4,h5,h6,blockquote,[role=note],[data-footnote])]:max-w-prose",
      )
      .onMount(followLinks({ changesAddress: false }));

    const showsMatches =
      highlighter.shown() === matches.length && (matches.length === 0 || !characterCode.test(body));

    return h.div
      .onMount(revealMatch({ wanted, text, current }))
      .children(showsMatches ? formatted : recordedText(h, body, phrase));
  },
});
