import { randomUUID } from "node:crypto";

import { Clock, Context, Effect, Layer, Schedule, Scope } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { AuditLog } from "../activity/auditLog.ts";
import { stillHasFleetAccess } from "../client/clientGrants.ts";
import { currentOrigin } from "../client/currentOrigin.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";
import { AgentSessions, type OnlineAgent } from "./agentSessions.ts";
import { makeAgentQueries } from "./makeAgentQueries.ts";
import { TransferRelay } from "./transferRelay.ts";

import type {
  FileRequest,
  FileResult,
  FileReview,
  TransferCommand,
  TransferReply,
} from "@fleetfrog/protocol/domain/fileTransfer";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";

interface Transfer {
  readonly review: FileReview;
  readonly owner: UserId;
  readonly grant: string | undefined;
  expires: number;
  result: FileResult;
  stop?: () => void;
  cancelling?: boolean;
}

const failed = (message: string) => ({ _tag: "Failed", message }) as const;
const expired = failed("This transfer expired. Review the files again.");
const unexpected = failed("The machine couldn't confirm the transfer. Review the files again.");
const lifetime = 600_000;

const make = Effect.gen(function* () {
  const sessions = yield* AgentSessions;
  const sql = yield* SqlClient.SqlClient;
  const machines = yield* MachineStore;
  const audit = yield* AuditLog;
  const relay = yield* TransferRelay;
  const scope = yield* Scope.Scope;

  const queries = makeAgentQueries<
    TransferReply | { readonly _tag: "Unanswered"; readonly message: string }
  >({ timeout: "10 seconds", unanswered: (message) => ({ _tag: "Unanswered", message }) });

  const transfers = new Map<string, Transfer>();

  function* activeTransfers() {
    for (const transfer of transfers.values()) {
      const { result } = transfer;

      if (
        result._tag === "Running" ||
        result._tag === "Reconnecting" ||
        result._tag === "Cancelling"
      ) {
        yield transfer;
      }
    }
  }

  const busy = Effect.sync(() => {
    const endpoints = new Set<MachineId>();

    for (const { review } of activeTransfers()) {
      endpoints.add(review.machine);
      endpoints.add(review.to);
    }

    return endpoints;
  });

  const ask = (machine: MachineId, request: TransferCommand, agent?: OnlineAgent) =>
    queries.ask(machine, (requestId) =>
      sessions.send(machine, HubCommand.cases.Transfer.make({ request, requestId }), agent?.since),
    );

  const isAllowed = (
    agent: OnlineAgent | undefined,
    tier: "send" | "receive",
  ): agent is OnlineAgent =>
    agent !== undefined &&
    agent.capabilities.policyReadable &&
    agent.capabilities.allowedTiers.includes(tier);

  const cancel = (review: FileReview) =>
    Effect.forEach(
      [review.machine, review.to],
      (machine) =>
        sessions.send(machine, {
          _tag: "Transfer",
          requestId: randomUUID(),
          request: { _tag: "Cancel", id: review.id },
        }),
      { discard: true },
    );

  const endpoint = (machine: MachineId) =>
    machines
      .findForChange(machine)
      .pipe(Effect.catchTag("MachineNotFound", () => Effect.fail(new Denied())));

  const run = Effect.fn("FileTransfers.run")(function* (
    transfer: Transfer,
    record: (state: "Started" | "Sent" | "Failed" | "Cancelled") => ReturnType<typeof audit.record>,
  ) {
    const { review, owner, grant } = transfer;
    const { id, machine, to, total } = review;

    const start = {
      _tag: "Start",
      id,
      replace: review.files.some((f) => f.previous !== null),
    } as const;

    const poll = { _tag: "Poll", id } as const;
    let missingSince: number | undefined;

    const reconnect = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      missingSince ??= now;

      if (now - missingSince > 90_000) {
        return failed("A machine disconnected. Check the destination before trying again.");
      }

      const bytes = "bytes" in transfer.result ? transfer.result.bytes : 0;

      return { _tag: "Reconnecting", id, total, bytes } as const;
    });

    const step = Effect.fnUntraced(function* (command: TransferCommand) {
      const online = yield* sessions.online;

      if (command._tag === "Poll" && !online.has(to)) {
        return yield* reconnect;
      }

      const request = transfer.cancelling ? { _tag: "Cancel" as const, id } : command;

      const [from, into] = yield* Effect.all([ask(machine, request), ask(to, request)], {
        concurrency: 2,
      });

      if (into._tag === "Complete") {
        return { _tag: "Complete", id, total } as const;
      }

      if (into._tag === "Failed" || into._tag === "Cancelled") {
        return into;
      }

      if (!transfer.cancelling && (from._tag === "Failed" || from._tag === "Cancelled")) {
        return from;
      }

      if (into._tag === "Unanswered" || (!transfer.cancelling && from._tag === "Unanswered")) {
        return yield* reconnect;
      }

      missingSince = undefined;

      if (into._tag === "Running" || into._tag === "Reconnecting") {
        return { ...into, id, total };
      }

      return unexpected;
    });

    const stopWithoutAccess = Effect.gen(function* () {
      if (
        grant !== undefined &&
        !transfer.cancelling &&
        !(yield* stillHasFleetAccess(sql, owner, grant, "admin"))
      ) {
        transfer.cancelling = true;
        transfer.stop?.();
      }
    }).pipe(Effect.catch(logStorageFailure));

    const advance = Effect.fnUntraced(function* (command: TransferCommand) {
      yield* stopWithoutAccess;
      const result = yield* step(command);

      transfer.result =
        transfer.cancelling && (result._tag === "Running" || result._tag === "Reconnecting")
          ? { ...result, _tag: "Cancelling" }
          : result;

      return result._tag === "Running" || result._tag === "Reconnecting";
    });

    if (yield* advance(start)) {
      yield* advance(poll).pipe(
        Effect.repeat({ schedule: Schedule.spaced("1 second"), while: (active) => active }),
      );
    }

    transfer.stop?.();
    transfer.expires = (yield* Clock.currentTimeMillis) + lifetime;

    const state =
      transfer.result._tag === "Complete"
        ? "Sent"
        : transfer.result._tag === "Cancelled"
          ? "Cancelled"
          : "Failed";

    if (state !== "Sent") {
      yield* cancel(review);
    }

    yield* record(state).pipe(Effect.catch(logStorageFailure));
  });

  const folders = Effect.gen(function* () {
    const caller = yield* CurrentCaller;

    if (
      caller.role !== "admin" ||
      !(yield* Effect.isSuccess(caller._tag === "Grant" ? caller.fleetActions : caller.write))
    ) {
      return [];
    }

    const online = yield* sessions.online;

    const active = [...online].filter(
      ([, { capabilities }]) =>
        capabilities.policyReadable &&
        capabilities.allowedTiers.some((tier) => tier === "send" || tier === "receive"),
    );

    if (active.length === 0) {
      return [];
    }

    const names = new Map(
      (yield* machines.all).map((machine) => [machine.id, machineLabel(machine)]),
    );

    return yield* Effect.forEach(
      active,
      ([id, agent]) => {
        const { capabilities } = agent;

        const roots = Effect.fnUntraced(function* (tier: "send" | "receive") {
          if (!capabilities.allowedTiers.includes(tier)) {
            return undefined;
          }

          if (capabilities.sendsProjectFiles) {
            const reply = yield* ask(
              id,
              {
                _tag: "List",
                folder: ".",
                receive: tier === "receive",
                rootsOnly: true,
              },
              agent,
            ).pipe(
              Effect.timeoutOrElse({ duration: "500 millis", orElse: () => Effect.succeed(null) }),
            );

            if (reply?._tag === "Listed") {
              return reply.roots;
            }
          }

          return "files-list";
        });

        return Effect.all(
          {
            id: Effect.succeed(id),
            machine: Effect.succeed(names.get(id) ?? id),
            send: roots("send"),
            receive: roots("receive"),
          },
          { concurrency: "unbounded" },
        );
      },
      { concurrency: "unbounded" },
    );
  });

  const request = Effect.fn("FileTransfers.request")(function* (input: FileRequest) {
    const caller = yield* CurrentCaller;

    if (caller.role !== "admin") {
      return yield* new Denied();
    }

    if (caller._tag === "Grant") {
      yield* caller.fleetActions;
    } else {
      yield* caller.write;
    }

    const now = yield* Clock.currentTimeMillis;

    for (const [id, transfer] of transfers) {
      if (transfer.expires <= now) {
        transfers.delete(id);
      }
    }

    if (input._tag === "Active") {
      for (const { review, owner, grant, result } of activeTransfers()) {
        if (
          owner === caller.owner &&
          (caller._tag === "Owner" || grant === caller.id) &&
          (review.machine === input.machine || review.to === input.machine)
        ) {
          return result;
        }
      }

      return { _tag: "Idle" } as const;
    }

    if (input._tag === "List") {
      const { machine, receive, folder } = input;

      const agent = (yield* sessions.online).get(machine);

      if (!isAllowed(agent, receive ? "receive" : "send")) {
        return failed("Choose an online machine that allows file transfers.");
      }

      const reply = yield* ask(machine, { _tag: "List", receive, folder }, agent);

      return reply._tag === "Listed" || reply._tag === "Failed" ? reply : unexpected;
    }

    if (input._tag === "Review") {
      const { machine, to, names, folder, destination } = input;

      const online = yield* sessions.online;
      const sender = online.get(machine);
      const receiver = online.get(to);

      if (machine === to || !isAllowed(sender, "send") || !isAllowed(receiver, "receive")) {
        return failed("Choose two online machines that allow sending and receiving.");
      }

      const id = randomUUID();

      const offer = yield* ask(
        machine,
        {
          _tag: "Offer",
          ...(sender.capabilities.sendsProjectFiles &&
            !receiver.capabilities.sendsProjectFiles && { legacyReceiver: true }),
          id,
          peer: to,
          names,
          folder,
          destination,
        },
        sender,
      );

      if (offer._tag === "Failed") {
        return offer;
      }

      if (
        offer._tag !== "Offered" ||
        offer.manifest.id !== id ||
        offer.manifest.destination !== destination
      ) {
        return unexpected;
      }

      const { manifest } = offer;
      const check = yield* ask(to, { _tag: "Check", peer: machine, manifest }, receiver);

      if (check._tag === "Failed") {
        return check;
      }

      if (check._tag !== "Checked" || check.previous.length !== manifest.files.length) {
        return unexpected;
      }

      const files = manifest.files.map(({ path, size }, i) => ({
        path,
        size,
        previous: check.previous[i] ?? null,
      }));

      const total = files.reduce((n, f) => n + f.size, 0);

      if (!Number.isSafeInteger(total)) {
        return failed("Choose a smaller transfer.");
      }

      const client =
        caller._tag === "Grant"
          ? ((yield* audit.clientLabel(caller.owner, caller.id)) ?? "Connected client")
          : null;

      const review = {
        id,
        machine,
        to,
        source: manifest.source,
        destination: check.folder,
        files,
        total,
        ...(offer.omitted && { omitted: offer.omitted }),
        client,
      };

      const result = { _tag: "Review", ...review } as const;

      if (transfers.size >= 64) {
        const oldest = Array.from(transfers.values()).find((entry) =>
          Number.isFinite(entry.expires),
        );

        if (!oldest) {
          return failed("Wait for another transfer to finish.");
        }

        transfers.delete(oldest.review.id);
      }

      transfers.set(id, {
        review,
        result,
        owner: caller.owner,
        grant: caller._tag === "Grant" ? caller.id : undefined,
        expires: now + lifetime,
      });

      return result;
    }

    const transfer = transfers.get(input.id);

    if (
      !transfer ||
      transfer.owner !== caller.owner ||
      (caller._tag === "Grant" && caller.id !== transfer.grant)
    ) {
      return expired;
    }

    const { result, review } = transfer;

    if (input._tag === "Status") {
      return result;
    }

    if (input._tag === "Cancel") {
      if (result._tag === "Review") {
        transfer.result = { _tag: "Cancelled" };
        yield* cancel(review);
      } else if (result._tag === "Running" || result._tag === "Reconnecting") {
        transfer.cancelling = true;
        transfer.result = { ...result, _tag: "Cancelling" };
        transfer.stop?.();
        yield* cancel(review);
      }

      return transfer.result;
    }

    if (result._tag !== "Review") {
      return result;
    }

    if (review.files.some((f) => f.previous !== null)) {
      if (caller._tag === "Grant") {
        const url =
          (yield* currentOrigin) + "/fleet/" + review.machine + "?tab=files&transfer=" + review.id;

        return { _tag: "Approval", id: review.id, url } as const;
      }

      if (!input.replace) {
        return failed("Review the files to replace before sending.");
      }
    }

    const actor = yield* audit.person(caller.owner);
    const { grant } = transfer;

    if (grant !== undefined && !(yield* stillHasFleetAccess(sql, transfer.owner, grant, "admin"))) {
      return yield* new Denied();
    }

    if (transfer.result !== result) {
      return transfer.result;
    }

    const running = { _tag: "Running", id: input.id, bytes: 0, total: review.total } as const;
    transfer.result = running;
    transfer.expires = Infinity;

    return yield* Effect.gen(function* () {
      const from = yield* endpoint(review.machine);
      const to = yield* endpoint(review.to);

      if (from.update?._tag === "Updating" || to.update?._tag === "Updating") {
        transfer.result = failed(
          "Wait for the agent update to finish, then review the files again.",
        );
        transfer.expires = now + lifetime;

        return transfer.result;
      }

      const record = (state: "Started" | "Sent" | "Failed" | "Cancelled") =>
        audit.record(
          {
            _tag: "FileTransfer",
            state,
            machineId: review.machine,
            destinationId: review.to,
            from: machineLabel(from),
            to: machineLabel(to),
            source: review.source,
            destination: review.destination,
            names: review.files.slice(0, 8).map((f) => f.path),
            files: review.files.length,
            replacements: review.files.filter((f) => f.previous !== null).length,
            bytes: review.total,
          },
          actor,
          grant,
        );

      yield* record("Started");

      if (transfer.cancelling) {
        transfer.result = { _tag: "Cancelled" };
        transfer.expires = now + lifetime;
        yield* record("Cancelled").pipe(Effect.catch(logStorageFailure));

        return transfer.result;
      }

      transfer.stop = yield* relay.open(input.id, review.machine, review.to);
      yield* run(transfer, record).pipe(Effect.forkIn(scope));

      return running;
    }).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          transfer.result = unexpected;
          transfer.expires = now + lifetime;
        }),
      ),
      Effect.uninterruptible,
    );
  });

  return { busy, folders, request, answer: queries.answer };
});

export class FileTransfers extends Context.Service<FileTransfers, Effect.Success<typeof make>>()(
  "fleetfrog/FileTransfers",
) {
  static readonly layer = Layer.effect(this)(make);
}
