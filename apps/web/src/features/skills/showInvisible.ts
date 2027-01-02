const invisible =
  /(?!\uFE0F)[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Zl}\p{Zp}\u2800]|[^\P{Cc}\t\n\r]|\r(?!\n)/gu;

const invisibleInPath =
  /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Zl}\p{Zp}\p{Cc}\u2800]|[^\P{Zs} ]/gu;

const label = (character: string) =>
  `⟦U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟧`;

export const showInvisible = (text: string) => text.replace(invisible, label);

export const showInvisibleInPath = (path: string) => path.replace(invisibleInPath, label);
