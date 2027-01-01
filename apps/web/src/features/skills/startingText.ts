const plain = /^\p{L}[\p{L}\p{N} ,.()/-]*$/u;
const notText = /^(?:true|false|null|yes|no|on|off|y|n)$/iu;

const yamlText = (value: string) =>
  plain.test(value) && !notText.test(value) ? value : JSON.stringify(value);

const titleFrom = (name: string) => {
  const words = name.replaceAll("-", " ");

  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const startingText = (name: string, description: string) =>
  `---
name: ${yamlText(name)}
description: ${yamlText(description)}
---

# ${titleFrom(name)}
`;
