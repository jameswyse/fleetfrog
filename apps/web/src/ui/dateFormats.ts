export const dateAndTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export const timeOfDay = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
