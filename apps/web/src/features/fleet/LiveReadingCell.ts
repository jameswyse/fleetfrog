import { Schema } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { Machine } from "@fleetfrog/protocol/domain/fleet";

import { describeLiveReading, WatchedReadings } from "./liveReadings.ts";
import { MachineReadingCell } from "./ReadingCell.ts";

export const LiveReadingCell = Html.component({
  name: "LiveReadingCell",
  props: Schema.Struct({
    machine: Machine,
    reading: Schema.Literals(["cpu", "memory"]),
    compact: Schema.Boolean,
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

      return MachineReadingCell(h, {
        ...describeLiveReading(h.queries.readings, machine, reading),
        reading,
        compact,
      });
    },
  })
  .pipe(Component.provide(WatchedReadings.layer));
