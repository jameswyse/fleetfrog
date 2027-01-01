import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import { MonitorSmartphone } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { machineLabel, type Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Html } from "effect/ui/html";

const inspectMachines = Mount.make("InspectMachines", {}, (graph: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listening = new AbortController();
      const { signal } = listening;
      let selected: HTMLAnchorElement | null = null;

      function bar(target: EventTarget | null) {
        return target instanceof Element && graph.contains(target) ? target.closest("a") : null;
      }

      function show(link: HTMLAnchorElement | null) {
        if (link === selected) {
          return;
        }

        selected?.removeAttribute("data-active");
        selected = link;

        if (!link) {
          return;
        }

        link.dataset.active = "";
        const tip = link.querySelector("span");

        if (tip) {
          tip.style.left = "50%";
          const { left, right } = tip.getBoundingClientRect();

          const shift =
            Math.max(8 - left, 0) - Math.max(right - document.documentElement.clientWidth + 8, 0);

          tip.style.left = `calc(50% + ${shift}px)`;
        }
      }

      function updateTabStop() {
        const active = bar(document.activeElement) ?? graph.querySelector("a");

        for (const link of graph.querySelectorAll("a")) {
          link.tabIndex = link === active ? 0 : -1;
        }
      }

      const order = new MutationObserver(updateTabStop);
      order.observe(graph, { childList: true });
      updateTabStop();
      graph.addEventListener(
        "focusin",
        (event) => {
          updateTabStop();
          show(bar(event.target));
        },
        { signal },
      );
      graph.addEventListener(
        "focusout",
        () => {
          show(null);
          updateTabStop();
        },
        { signal },
      );
      graph.addEventListener(
        "keydown",
        (event) => {
          const current = bar(event.target);

          if (!current) {
            return;
          }

          const previous = event.key === "ArrowLeft" || event.key === "ArrowUp";

          if (!previous && event.key !== "ArrowRight" && event.key !== "ArrowDown") {
            return;
          }

          event.preventDefault();
          const next = previous ? current.previousElementSibling : current.nextElementSibling;

          if (next instanceof HTMLAnchorElement) {
            next.focus();
          }
        },
        { signal },
      );
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key === "Escape") {
            show(null);
          }
        },
        { signal },
      );
      graph.addEventListener(
        "pointerover",
        (event) => {
          if (event.pointerType !== "touch") {
            show(bar(event.target));
          }
        },
        { signal },
      );
      graph.addEventListener(
        "pointerleave",
        (event) => {
          if (event.pointerType !== "touch") {
            show(null);
          }
        },
        { signal },
      );
      document.addEventListener("pointerdown", (event) => show(bar(event.target)), { signal });
      graph.addEventListener(
        "pointermove",
        (event) => {
          if (event.pointerType === "touch") {
            const link = bar(document.elementFromPoint(event.clientX, event.clientY));

            if (link) {
              show(link);
            }
          }
        },
        { signal },
      );
      graph.addEventListener(
        "touchend",
        (event) => {
          event.preventDefault();

          const touch = event.changedTouches[0];

          if (
            touch &&
            event.target instanceof HTMLSpanElement &&
            event.target === document.elementFromPoint(touch.clientX, touch.clientY)
          ) {
            bar(event.target)?.click();
          }
        },
        { signal, passive: false },
      );

      return () => {
        order.disconnect();
        listening.abort();
      };
    }),
    (release) => Effect.sync(release),
  ).pipe(Effect.as(Component.noop)),
);

const isOnline = ({ connection }: Machine) => connection._tag === "Online";

export function MachinesOnline<M>(h: Html.H<M>, machines: ReadonlyArray<Machine>) {
  const online = machines.filter(isOnline).length;

  return h.div.class("fleet-stat").children(
    h.dt.children(Icon(h, MonitorSmartphone), "Machines"),
    h.dd
      .class("fleet-total")
      .attr("aria-hidden", "true")
      .children(
        String(online),
        h.b.children("/"),
        String(machines.length),
        h.span.children(" online"),
      ),
    h.dd
      .class("fleet-machines")
      .onMount(inspectMachines())
      .children(
        h.span
          .class("sr-only")
          .children(`${online} of ${plural(machines.length, "machine")} online`),
        machines.map((machine) => {
          const up = isOnline(machine);
          const name = machineLabel(machine);
          const status = up ? "online" : "offline";

          return h.a
            .key(machine.id)
            .attrs({
              href: AppRoute.Machine.href({ params: { machineId: machine.id } }),
              tabindex: "-1",
              "aria-label": `${name}: ${status}`,
            })
            .class(up ? "online" : "offline")
            .children(h.span.attr("aria-hidden", "true").children(`${name} · ${status}`));
        }),
      ),
  );
}
