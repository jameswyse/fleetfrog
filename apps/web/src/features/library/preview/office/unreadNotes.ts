import { previewAdvice } from "../previewPlace.ts";

export const unreadNotes = {
  TooLarge: `This file is too large to show here. ${previewAdvice.dashboard.open}`,
  Unreadable: `This file couldn’t be shown. ${previewAdvice.dashboard.open}`,
  NothingShown: `Nothing in this document can be shown here. ${previewAdvice.dashboard.open}`,
};
