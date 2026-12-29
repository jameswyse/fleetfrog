export const dateAndTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export const timeOfDay = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });

export const dayAndTime = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});
