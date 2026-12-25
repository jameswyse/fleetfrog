import { Option } from "effect";

import { AppRoute, titles } from "#/app/routes.ts";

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

  const shared = { id: `${page}${separator}${doing}`, type: "late", timeout: 0 };

  return problem._tag === "Refused"
    ? {
        ...shared,
        title: `Couldn't ${doing}`,
        ...(problem.reason !== null && { description: problem.reason }),
      }
    : {
        ...shared,
        title: `Couldn't confirm the request to ${doing}`,
        description: "It may have worked. Check before you try again.",
      };
}
