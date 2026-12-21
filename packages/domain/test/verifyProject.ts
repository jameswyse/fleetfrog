import * as Verify from "@alchemy.run/domain/Verify";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { Project } from "../src/Project/Project.aggregate.ts";

Verify.aggregate(Project, {
  source: new URL("../src/Project/Project.aggregate.ts", import.meta.url),
  depth: 2,
  budget: 200,
}).pipe(
  Effect.flatMap((report) => Console.log(Verify.render(report))),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
