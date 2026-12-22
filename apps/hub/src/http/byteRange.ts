export interface ByteRange {
  readonly start: number;
  readonly length: number;
}

export function byteRange(header: string, size: number): ByteRange | "unsatisfiable" | null {
  const [, from, to] = /^bytes=\s*(\d*)\s*-\s*(\d*)\s*$/iu.exec(header.trim()) ?? [];

  if (from === undefined || to === undefined || (from === "" && to === "")) {
    return null;
  }

  const start = from === "" ? Math.max(0, size - Number(to)) : Number(from);
  const end = from === "" || to === "" ? size - 1 : Math.min(Number(to), size - 1);

  if (start > end) {
    return from !== "" && to !== "" && Number(to) < Number(from) ? null : "unsatisfiable";
  }

  return { start, length: end - start + 1 };
}
