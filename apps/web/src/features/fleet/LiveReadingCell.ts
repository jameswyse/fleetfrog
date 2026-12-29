import { Schema } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { ChartedMetric } from "@fleetfrog/protocol/domain/preferences";

import { FigureCell } from "./FigureCell.ts";
import {
  describeLiveReading,
  liveReadingOf,
  WatchedReadings,
  withLiveReading,
} from "./liveReadings.ts";
import { MachineReadingCell } from "./ReadingCell.ts";

export const LiveReadingCell = Html.component({
  name: "LiveReadingCell",
  props: Schema.Struct({
    machine: Machine,
    reading: ChartedMetric.pick(["cpu", "memory", "network", "temperature"]),
    compact: Schema.Boolean,
    fahrenheit: Schema.Boolean,
    live: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    readings: {
      query: WatchedReadings,
      args: ({ props: { live } }) => (live ? {} : undefined),
    },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { machine, reading, compact } = h.props;

      if (reading === "network" || reading === "temperature") {
        const live = liveReadingOf(h.queries.readings, machine.id);

        return FigureCell(h, {
          stored: machine,
          fahrenheit: h.props.fahrenheit,
          machine: withLiveReading(machine, live),
          reading,
          compact,
          stopped: live?.stopped ?? false,
        });
      }

      return MachineReadingCell(h, {
        ...describeLiveReading(h.queries.readings, machine, reading),
        reading,
        compact,
      });
    },
  })
  .pipe(Component.provide(WatchedReadings.layer));
