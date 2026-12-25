const wide = /^[ \t]*(?:(?:flowchart|graph)[ \t]+(?:LR|RL)|gantt|timeline|gitGraph|journey)\b/mu;

const chart = /^[ \t]*(?:pie|quadrantChart|xychart-beta|radar-beta)\b/mu;

const accessibleTitle = /^[ \t]*accTitle[ \t]*:[ \t]*(\S.*)$/mu;
const accessibleDescription = /^[ \t]*accDescr[ \t]*:[ \t]*(\S.*)$/mu;
const shownTitle = /^[ \t]*title\b[ \t:]*(\S.*)$/mu;

export function diagramDescription(source: string) {
  const title = (accessibleTitle.exec(source) ?? shownTitle.exec(source))?.[1];
  const description = accessibleDescription.exec(source)?.[1];

  return [title === undefined ? "Diagram" : `Diagram: ${title}`, description]
    .filter((part) => part !== undefined)
    .join(". ");
}

export function heightKeptFor(source: string) {
  if (chart.test(source)) {
    return 360;
  }

  const lines = source.split("\n").filter((line) => line.trim() !== "").length;

  return Math.min(480, Math.max(160, 120 + lines * (wide.test(source) ? 18 : 28)));
}
