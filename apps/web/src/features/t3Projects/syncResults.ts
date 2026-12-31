import { CircleCheck, TriangleAlert } from "lucide";

import { Spinner } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";

import { describeNotMade, list, machineProblems } from "./t3ProjectCopy.ts";

import type { Html } from "effect/ui/html";

import type {
  ChosenT3Changes,
  T3MachineResult,
  T3ProjectsPlan,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

type Result = T3MachineResult["result"];

function changeNames({ projects }: T3ProjectsPlan) {
  return new Map(
    projects.flatMap(({ name, machines }) =>
      machines.flatMap(({ changes }) =>
        changes.flatMap((change) =>
          change._tag === "FolderTaken"
            ? []
            : [
                [
                  change.key,
                  { tag: change._tag, name: change._tag === "Archive" ? change.title : name },
                ] as const,
              ],
        ),
      ),
    ),
  );
}

const verbs = [
  ["Add", "Added"],
  ["Update", "Updated"],
  ["Archive", "Archived"],
] as const;

function describeMade(
  names: ReturnType<typeof changeNames>,
  keys: readonly string[],
  result: Extract<Result, { _tag: "Updated" }>,
) {
  const notMade = new Set(result.notMade.map(({ key }) => key));
  const made = keys.flatMap((key) => (notMade.has(key) ? [] : (names.get(key) ?? [])));

  return verbs.flatMap(([tag, verb]) => {
    const changed = made.flatMap((change) => (change.tag === tag ? change.name : []));

    return changed.length > 0 ? `${verb} ${list.format(changed)}` : [];
  });
}

function describeResult(result: Result | undefined, total: number, finished: boolean) {
  if (!result) {
    return finished ? "The hub stopped answering. Check again to see what changed." : "Syncing…";
  }

  switch (result._tag) {
    case "Updated": {
      const made = total - result.notMade.length;

      return made === total
        ? `${plural(total, "change")} made`
        : `${made} of ${plural(total, "change")} confirmed`;
    }

    case "PlanChanged":
      return "Nothing changed. Its projects are different now, so check again.";
    case "Unavailable":
      return "Nothing confirmed. " + machineProblems[result.problem];

    default: {
      const exhaustive: never = result;

      return exhaustive;
    }
  }
}

export function syncResults<M>(
  h: Html.H<M>,
  sent: {
    readonly plan: T3ProjectsPlan;
    readonly changes: readonly ChosenT3Changes[];
    readonly results: readonly T3MachineResult[];
    readonly finished: boolean;
  },
  machines: readonly PicturedMachine[],
) {
  const { plan, changes, results, finished } = sent;
  const names = changeNames(plan);

  return h.ul
    .attr("aria-live", "polite")
    .class("divide-y divide-line rounded-xl border border-line bg-surface")
    .children(
      changes.map(({ machineId, keys }) => {
        const result = results.find((each) => each.machineId === machineId)?.result;
        const complete = result?._tag === "Updated" && result.notMade.length === 0;
        const label = plan.machines.find((each) => each.machineId === machineId)?.label ?? "";

        return h.li
          .key(machineId)
          .class("flex gap-3 px-3 py-3 sm:px-4")
          .children(
            h.span
              .class("mt-0.5 flex size-4 shrink-0 items-center justify-center")
              .children(
                !result && !finished
                  ? Spinner(h, "", "size-4")
                  : complete
                    ? Icon(h, CircleCheck, "size-4 text-clean")
                    : Icon(h, TriangleAlert, "size-4 text-changes"),
              ),
            h.div
              .class(
                "min-w-0 flex-1 wrap-anywhere md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,3fr)] md:gap-x-6",
              )
              .children(
                h.span.class("font-medium").children(
                  MachineLabel(h, {
                    key: "result-" + machineId,
                    id: machineId,
                    machines,
                    name: label,
                  }),
                ),
                h.span
                  .class("text-ink-muted")
                  .children(
                    h.span.class("md:hidden").children(" · "),
                    describeResult(result, keys.length, finished),
                  ),
                result?._tag === "Updated" &&
                  h.div
                    .class("space-y-1 max-md:mt-1 md:col-start-2")
                    .children(
                      result.stopped && h.p.children(machineProblems[result.stopped]),
                      ...describeMade(names, keys, result).map((made) =>
                        h.p.key(made).class("max-md:hidden").children(made),
                      ),
                      result.notMade.length > 0 &&
                        h.ul
                          .class("space-y-1")
                          .children(
                            result.notMade.map(({ key, reason }) =>
                              h.li
                                .key(key)
                                .children(
                                  h.span
                                    .class("font-medium")
                                    .children(names.get(key)?.name ?? "A project"),
                                  h.span
                                    .class("text-ink-muted")
                                    .children(" · ", describeNotMade(reason)),
                                ),
                            ),
                          ),
                    ),
              ),
          );
      }),
    );
}
