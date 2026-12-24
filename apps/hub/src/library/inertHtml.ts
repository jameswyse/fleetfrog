const firstAttributes = new Map([
  ["a", "rel=noreferrer"],
  ["area", "rel=noreferrer"],
  ["frame", "src=about:blank"],
  ["iframe", "srcdoc"],
  ["link", "rel=stylesheet"],
  ["meta", "name"],
]);

const everyTag = /<(link|iframe|frame|area|a|meta(?!\s+name=["']?color-scheme["'\s]))(?=[\s/>])/giu;

const tagsUnlikeComparisons =
  /<(link|iframe|frame|meta(?!\s+name=["']?color-scheme["'\s]))(?=[\s/>])/giu;

export const inertHtml = (html: string, { runsScripts }: { readonly runsScripts: boolean }) =>
  html.replace(
    runsScripts ? tagsUnlikeComparisons : everyTag,
    (tag, name: string) => `${tag} ${firstAttributes.get(name.toLowerCase()) ?? ""} `,
  );

export const hasScripts = (html: string) =>
  /<script[\s/>]|<[a-z][^<>]*\son[a-z]+\s*=|javascript:/iu.test(html);
