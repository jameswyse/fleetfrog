export function distinguishingPrefix(id: string, matching: ReadonlyArray<{ readonly id: string }>) {
  const others = matching.filter((g) => g.id !== id);

  if (!others.length) {
    return undefined;
  }

  let length = 4;

  while (others.some((g) => g.id.slice(0, length) === id.slice(0, length))) {
    length++;
  }

  return id.slice(0, length);
}
