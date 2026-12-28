# Trace the hub

The hub can send traces to a viewer on your computer, so you can see what a request did and how long each step took. Tracing is off until you turn it on.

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

Jaeger can mark a rename or project edit **Incomplete** when the caller passes a parent ID but only the hub exports spans. Check the hub operation and its children in the timeline.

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

## Add a hub operation

- Declare the payload, result and expected errors in the shared RPC group. Let Effect RPC decode the request and propagate trace context. Keep access checks in the hub even when the dashboard hides a control.
- Compose services in [HubServices](../../apps/hub/src/hubServices.ts). Use `Effect.gen` for the handler and a stable `Effect.fn("Service.operation")` name for each service call worth timing. [MachineStore.find](../../apps/hub/src/machines/machineStore.ts) keeps a missing machine distinct from a database failure. Use the existing RPC span for the handler.
- [HubTracing](../../apps/hub/src/hubTracing.ts) selects spans for machine renames, project operations and history. Use fixed names and a closed list of permitted operations and outcomes. Keep request values out of names. Export IDs, timing, kind and status code only, alongside fixed service and SDK metadata. Exception messages and stacks can contain input even when attributes are empty. Check the serialised bytes for both success and failure.
