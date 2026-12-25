import { notice } from "#/ui/notice.ts";

import type { SaveState } from "#/ui/SaveState.ts";

const viewSave = notice("view-save");

export const viewSaveNotice = (state: SaveState) =>
  state._tag === "Failed" ? viewSave.failed(state.message) : viewSave.cleared;
