export const dateAndTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export const timeOfDay = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
