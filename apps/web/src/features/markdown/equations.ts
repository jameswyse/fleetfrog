export const longestExpression = 4096;
export const mostExpressions = 200;

const formulas =
  /(?<![\\$])\$\$((?:[^$\\`|]|\\[^`|])+)\$\$(?!\$)|(?<![\w$\\])\$(?!\s)((?:[^$\\`|\n]|\\[^`|\n])+)(?<!\s)\$(?![\w$])/gu;

export const equationMarker = /\uE000\d+\uE001/gu;

export function separateEquations(source: string) {
  const equations = new Map<string, string>();

  if (!source.includes("$") || /\uE000|&#(?:0*57344|x0*e000);/iu.test(source)) {
    return { source, equations };
  }

  const masked = source.replace(formulas, (found, block: string | undefined, inline: string) => {
    const expression = block ?? inline;

    if (
      expression.length > longestExpression ||
      !expression.trim() ||
      /\]\([^\s)]*$/u.test(expression) ||
      /\n[ \t]*(?:\n|>)/u.test(expression)
    ) {
      return found;
    }

    const marker = `\uE000${equations.size}\uE001`;
    equations.set(marker, found);

    return marker;
  });

  return { source: masked, equations };
}
