import { Option, Redacted, Schema } from "effect";

import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { CopyButton } from "#/ui/CopyButton.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { GithubPath } from "@fleetfrog/protocol/domain/github";
import { remoteKey, RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { Html } from "effect/ui/html";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { GithubStatus } from "@fleetfrog/protocol/domain/github";

export function updateOrigin(origin: string | null, path: string, renamedTo: string) {
  if (
    !origin ||
    !Schema.is(GithubPath)(renamedTo) ||
    renamedTo.split("/")[0]?.toLowerCase() !== path.split("/")[0]?.toLowerCase() ||
    !Option.contains(remoteKey(origin), `remote:github.com/${path.toLowerCase()}`)
  ) {
    return null;
  }

  const command = "git remote set-url origin ";

  if (/^https:\/\//iu.test(origin)) {
    return `${command}https://github.com/${renamedTo}.git`;
  }

  if (/^ssh:\/\//iu.test(origin)) {
    return `${command}ssh://git@github.com/${renamedTo}.git`;
  }

  return origin.includes("://") ? null : `${command}git@github.com:${renamedTo}.git`;
}

export function GithubMoves<M>(h: Html.H<M>, moves: GithubStatus["moves"], fleet: Fleet | null) {
  const machines = new Map(fleet?.machines.map((machine) => [machine.id, machineLabel(machine)]));
  const repositories = new Map(fleet?.repositories.map((repo) => [repo.key, repo]));

  return h.ul.class("divide-y divide-line text-sm", clearsAppHeader).children(
    moves.map(({ path, renamedTo }) => {
      const repo = repositories.get(RepositoryKey.make(`remote:github.com/${path}`));
      const name = h.span.class("font-medium wrap-anywhere").children(path);
      const row = h.li.key(path).class("px-5 py-4 max-xs:px-3");

      if (!renamedTo) {
        return row.children(name, " changed owners. Check the remote.");
      }

      const clones = Map.groupBy(repo?.checkouts ?? [], ({ machineId, checkout }) =>
        JSON.stringify([machineId, clonePath(checkout)]),
      );

      const copies = [...clones.values()].flatMap(
        (members) =>
          members.find(({ checkout }) => checkout.worktree._tag === "Main") ?? members[0] ?? [],
      );

      const title = h.span.children(
        name,
        " is now ",
        h.span.class("font-medium wrap-anywhere").children(renamedTo),
        ".",
      );

      if (copies.length === 0) {
        return row.children(title, " Update origin.");
      }

      const [first] = copies;
      const machine = first && copies.length === 1 && machines.get(first.machineId);

      return row.children(
        h.details.children(
          h.summary
            .class("cursor-pointer py-1 hover:text-accent-text")
            .children(title, machine ? ` Update origin on ${machine}.` : " Update origin."),
          h.ul.class("mt-2 divide-y divide-line").children(
            copies.map(({ machineId, checkout }) => {
              const command = updateOrigin(checkout.originUrl, path, renamedTo);
              const id = JSON.stringify([path, machineId, checkout.path]);

              return h.li
                .key(id)
                .class("flex flex-wrap items-center justify-between gap-3 py-2")
                .children(
                  h.div.class("min-w-0 grow basis-64 wrap-anywhere").children(
                    h.p
                      .class("text-ink-muted")
                      .attr("data-personal", "")
                      .children(
                        !machine &&
                          MachineLabel(h, {
                            key: id,
                            id: machineId,
                            name: machines.get(machineId) ?? "Unknown machine",
                            machines: fleet?.machines ?? [],
                          }),
                        " ",
                        h.code.class("text-xs").children(checkout.path),
                      ),
                    command && h.code.class("select-all text-xs").children(command),
                  ),
                  command &&
                    CopyButton(h, {
                      key: id,
                      props: {
                        label: "Copy command",
                        context: `for ${checkout.path} on ${machines.get(machineId)}`,
                        tone: "secondary",
                        text: Redacted.make(command),
                        whenCopied: "Command copied",
                        whenRefused: "Select the command to copy it.",
                      },
                    }),
                );
            }),
          ),
        ),
      );
    }),
  );
}
