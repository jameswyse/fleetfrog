import { Struct } from "effect";

export function applyPatch<Settings extends object>(current: Settings, patch: Partial<Settings>) {
  const changed = Struct.keys(patch).filter((key) => patch[key] !== current[key]);

  return changed.length === 0
    ? null
    : { next: { ...current, ...patch }, applied: Struct.pick(patch, changed) };
}
