import { notice } from "#/ui/notice.ts";

import type { SaveState } from "#/ui/SaveState.ts";

export function viewSaveNotice(view: string, state: SaveState) {
  const save = notice(`${view}-view-save`);

  return state._tag === "Failed" ? save.failed(state.message) : save.cleared;
}
