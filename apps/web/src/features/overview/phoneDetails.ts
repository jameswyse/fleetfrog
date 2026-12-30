import { Effect, Schema } from "effect";
import { Command, Component } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";

import { viewCopy } from "../preferences/preferenceCopy.ts";

export const phoneWidth = "(width < 47rem)";

const PhonePage = Schema.Literals([
  "fleet",
  "projects",
  "sessions",
  "library",
  "usage",
  "pullRequests",
  "localWork",
]);

export const PhoneView = Schema.Struct({
  phone: Schema.Boolean,
  details: Schema.Boolean,
});

function preference(page: typeof PhonePage.Type) {
  return viewCopy(`fleetfrog.phone.${page}.details`, Schema.Boolean, false);
}

export function watchPhoneView<M>(
  page: typeof PhonePage.Type,
  changed: (view: typeof PhoneView.Type) => M,
) {
  return HtmlSubscription.onMediaQuery(phoneWidth, (phone) =>
    changed({ phone, details: phone && preference(page).load() }),
  );
}

const saveDetails = Command.make(
  "web/SavePhoneDetails",
  { args: { page: PhonePage, details: Schema.Boolean } },
  ({ page, details }) =>
    Effect.sync(() => {
      preference(page).save(details);

      return Component.noop;
    }),
);

export const rememberDetails = (
  page: typeof PhonePage.Type,
  { current, details }: { current: boolean; details: boolean },
) => (current === details ? [] : [saveDetails.make({ page, details })]);
