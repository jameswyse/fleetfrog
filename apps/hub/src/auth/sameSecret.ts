import { timingSafeEqual } from "node:crypto";

export function sameSecret(previous: string, next: string) {
  const saved = Buffer.from(previous);
  const submitted = Buffer.from(next);

  return saved.length === submitted.length && timingSafeEqual(saved, submitted);
}
