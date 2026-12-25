import { Option } from "effect";

import { AppRoute, titles } from "#/app/routes.ts";
import { describeUnfinished } from "#/ui/notice.ts";

import type { ToastData } from "effect/ui/kit";

import type { LateFailure } from "#/rpc/lateFailures.ts";

const separator = "#";

export function failedPage(toastId: string) {
  return Option.getOrNull(AppRoute.parse(toastId.split(separator, 1)[0] ?? ""));
}

export function lateFailureToast({ task, page, problem }: LateFailure): ToastData {
  const route = Option.getOrNull(AppRoute.parse(page));

  const doing =
    task ?? (route === null ? "save a change" : `save a change on the ${titles[route._tag]} page`);

  return {
    id: `${page}${separator}${doing}`,
    type: "late",
    timeout: 0,
    ...describeUnfinished(doing, problem),
  };
}
