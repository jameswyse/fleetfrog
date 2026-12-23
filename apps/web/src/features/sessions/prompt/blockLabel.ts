const plainLabels = new Map([
  ["command-args", "Arguments"],
  ["command-name", "Command"],
  ["cwd", "Folder"],
  ["local-command-stderr", "Command errors"],
  ["local-command-stdout", "Command output"],
]);

const capitals = new Map(
  ["ID", "IDE", "MCP", "T3", "UI", "URL"].map((word) => [word.toLowerCase(), word]),
);

export function blockLabel(name: string) {
  const words = name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[-_.:\s]+/)
    .filter((word) => word !== "")
    .map((word) => capitals.get(word) ?? word)
    .join(" ");

  return plainLabels.get(name.toLowerCase()) ?? words.charAt(0).toUpperCase() + words.slice(1);
}
