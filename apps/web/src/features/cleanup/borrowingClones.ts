import type { Inspection } from "@fleetfrog/protocol/domain/trash";

const list = new Intl.ListFormat("en-AU", { type: "conjunction" });
const mostNamed = 5;

export function brokenClones(
  { items, total }: NonNullable<Inspection["borrowingClones"]>,
  action: "Trash" | "Delete",
) {
  const named = items.slice(0, mostNamed);
  const more = total - named.length;
  const names = list.format([...named, ...(more > 0 ? [`${more.toLocaleString()} more`] : [])]);

  const clones =
    total === 1
      ? "another clone that borrows"
      : `${total.toLocaleString()} other clones that borrow`;

  return action === "Trash"
    ? `This breaks ${clones} its Git history, until you restore it: ${names}`
    : `This breaks ${clones} its Git history, and you can't undo it: ${names}`;
}
