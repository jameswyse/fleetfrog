import entries from "./logos.json" with { type: "json" };

function normalize(text: string) {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll(/[^a-z0-9+#]/gu, "");
}

export const logos = Object.entries(entries).map(
  ([name, [label = name, category = "", aliases = ""]]) => ({
    name,
    label,
    category,
    terms: [name, label].map(normalize),
    aliases: aliases.split("|").map(normalize).filter(Boolean),
    keywords: normalize(category),
  }),
);

export function searchLogos(query: string) {
  const needle = normalize(query);

  if (!needle) {
    return query.trim() ? [] : logos;
  }

  const exact = [];
  const related = [];
  const starts = [];
  const contains = [];
  const categories = [];

  for (const logo of logos) {
    if (logo.terms.includes(needle)) {
      exact.push(logo);
    } else if (
      logo.aliases.includes(needle) ||
      logo.keywords === needle ||
      (needle === "ai" && logo.category.startsWith("AI "))
    ) {
      related.push(logo);
    } else if (logo.terms.some((term) => term.startsWith(needle))) {
      starts.push(logo);
    } else if (
      logo.terms.some((term) => term.includes(needle)) ||
      logo.aliases.some((term) => term.includes(needle))
    ) {
      contains.push(logo);
    } else if (logo.keywords.includes(needle)) {
      categories.push(logo);
    }
  }

  return [...exact, ...related, ...starts, ...contains, ...categories];
}
