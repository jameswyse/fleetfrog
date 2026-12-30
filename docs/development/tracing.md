# Trace the hub

The hub can send traces to a viewer on your computer, so you can see what a request did and how long each step took. Tracing is off until you turn it on. For an installed hub, see [Send traces to an OpenTelemetry receiver](../hosting.md#send-traces-to-an-opentelemetry-receiver).

## Start the local trace viewer

Use a trusted local Docker context with [Docker Engine 28 or later](https://docs.docker.com/engine/network/port-publishing/). Earlier versions can expose a loopback port to other machines on the same network. The viewer has no sign-in. Use synthetic data on a private development host.

In a separate terminal at the repository root, run the following command and leave it running.

```sh
pnpm dev:traces
```

Docker starts [Jaeger](https://www.jaegertracing.io/docs/2.23/getting-started/) with an in-memory store. It publishes the viewer on `127.0.0.1:16686` and the OTLP/HTTP receiver on `127.0.0.1:14318`. Wait for Jaeger to print `Everything is ready` in this terminal before enabling export. If Docker reports a port conflict, leave export off until you can start the viewer on both ports. Press Ctrl+C to stop the viewer and discard its data.

Start the hub with `FLEETFROG_TRACE_PORT=14318` and run one of the examples below. After the first batch arrives, open `http://127.0.0.1:16686` on the same machine. Under **Service**, select **fleetfrog-hub**. Choose a **Span Name** and select **Find Traces**. Open a result to see its timeline. If the service list is empty, give the hub a few seconds to send its first batch, then reload.

The viewer [disables its own tracing](https://www.jaegertracing.io/docs/2.23/operations/monitoring/) so searches show only the services that sent it spans.

## Trace a machine rename

Run the [hub tracing tests](../../apps/hub/src/hubTracing.test.ts) without a collector.

```sh
pnpm --filter @fleetfrog/hub test:unit src/hubTracing.test.ts
```

The tests use the dashboard RPC handlers and a temporary PostgreSQL schema. A temporary HTTP server on loopback captures the OTLP request body. A missing machine should produce a failed lookup and a typed `MachineNotFound` reply. After the machine joins, the same call should save its new name.

To inspect live spans, [start the viewer](#start-the-local-trace-viewer) and run the demo from the repository root.

```sh
FLEETFROG_TRACE_PORT=14318 pnpm dev:demo
```

Open the dashboard URL printed by Vite. The other Vite URL serves the website. Open **Fleet**, select a machine, change **Display name** and press Enter. Look for `RenameMachine` under `fleetfrog-hub`. Its child spans show the session check, lookup, write and activity record.

The hub starts a fresh trace for each RPC. A caller's trace ID, parent ID and sampling flag have no effect on what the hub exports. HTTP requests have separate spans named by method.

The hub bypasses environment proxies and sends batches directly to `http://127.0.0.1:14318/v1/traces`. Stop the receiver and rename the machine again. The dashboard should still show the new name. The exporter gives each attempt two seconds to finish, including the response body. After three failed retries it drops queued spans and pauses for a minute. Restart the hub without `FLEETFROG_TRACE_PORT` to turn export off. OpenTelemetry environment variables alone cannot enable it.

## Trace a session upload

[Pair an agent](README.md#pair-an-agent) with the viewer enabled and use a coding agent on that machine. Under `fleetfrog-hub`, search for `HistoryBatch` to find the first upload. Search for `HistoryPositions` to include checks that found nothing to send.

The agent sends no spans or trace IDs, so the hub starts a trace for each request.

| What to look for                        | How to read it                                                                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HistoryPositions`                      | The agent asks where to resume for up to 256 sessions at once. When nothing changed, no batch follows.                                                                               |
| `HistoryBatch`                          | Count requests to measure activity. A repeated batch can acknowledge data the hub already has.                                                                                       |
| `History.positions` or `History.append` | The time before `History.transaction` includes input checks and waiting for one of two import slots. The transaction includes acquiring a connection and committing or rolling back. |

Check the inner operation even if the RPC succeeded. `History.append.Denied` means sign-in is off, the machine is missing or has no owner, or collection is off for that machine or tool. `History.append.Held` means the hub couldn't use the batch, for example because it was malformed. For `Unavailable`, check the hub and database.

Each request has its own name, such as `History.Search`, `History.Session` or `History.Move`. A request the hub can't decode is `Client.request.Invalid`.

`.Interrupted` means the operation ended through interruption alone. If rollback also fails, the trace shows an error. A disconnected request may already have committed. Use the normal resume check to find out.

Export is optional and retries can deliver the same span more than once. Count each span ID once per trace. The hub never uses these IDs for access or to decide what to import.

## Find a slow database call

Open Sessions in the dashboard and look for `History.Sessions`. Expand `sql.transaction` to see the statements in order. For background work, search for `SessionDescriber.describeUnread` or `UsageCounter.countStale`. A job can run several transactions in one pass.

- Check `db.client.connection.wait_time_ms` on the transaction or statement. It measures the time from the start of the span to connection handoff, including statement preparation. The time is already part of the span.
- Look for `SQL advisory lock` or `SQL LOCK settings`. Their duration includes the round trip to PostgreSQL. A long wait here points to contention. An ordinary query can also wait for a lock, but its duration alone can't tell you why it was slow.
- Compare the remaining statements. For example, `SQL match thread senders` looks for sessions that exchanged messages. Some statements share a label. The hub exports fixed labels and leaves out query text, parameters and database names.

A span appears only after the operation finishes. A long-running subscription can still be open when you see its database calls. The exporter can drop spans when the viewer falls behind.

## Add a hub operation

Declare an RPC in the shared group. [HubTracing](../../apps/hub/src/hubTracing.ts) recognises registered requests automatically. Use [repeatInBackground](../../apps/hub/src/persistence/repeatInBackground.ts) for a polling worker. Give it a fixed task name because the viewer shows that name. For a subscription, time the work on each update separately from the wait for the next one.

Keep request values out of names. Allow only known fields and values through the exporter. Exceptions, event details, stacks and links can contain private data. Check the serialised bytes for both success and failure.

## Measure the cost of tracing

Use a disposable hub and a local JSON receiver. The [hosting figures](../hosting.md#send-traces-to-an-opentelemetry-receiver) are medians of four runs per configuration in alternating order. Each run used a synthetic PostgreSQL database with 2.4 million history events, four connections and a warm cache. CPU time includes the local HTTP client, hub and test receiver in one Node process. It excludes PostgreSQL and viewer storage. Page times cover the authenticated Sessions request through receipt of the response.

- At two requests per second, run 24 requests with six session description passes. The 95th percentile was 32 ms with tracing off and 46 ms with it on.
- Under continuous load, run 36 groups of 12 concurrent requests with one description pass per group. The 95th percentile was 106 ms with tracing off and 118 ms with it on. Exporting without connection timing took 4.83 CPU seconds. Keeping database spans in memory without exporting took 4.28 CPU seconds without connection timing and 4.17 with it. The difference between those last two runs was within the variation across repeats.

The host was shared. Repeat the comparison on the same machine before drawing conclusions about small changes.
