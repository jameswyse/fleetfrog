import { SaveState } from "#/ui/SaveState.ts";

export function saveSummary(saves: Readonly<Record<string, SaveState>>): SaveState {
  const states = Object.values(saves);

  return (
    states.find((state) => state._tag === "Failed") ??
    states.find((state) => state._tag === "Saving") ??
    states.find((state) => state._tag === "Saved") ??
    SaveState.Idle()
  );
}
