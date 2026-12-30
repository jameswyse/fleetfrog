import { fireworksFlash } from "@fleetfrog/protocol/domain/modelPrices";

import { checkoutStepsSaved, nodeUpgradeSaved, webhooksSaved } from "./demoLibrary.ts";
import { checkout, retries, resend, seedProblem } from "./demoRecords.ts";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

import type { DemoMachineKey } from "./demoFleetData.ts";

export const demoAgents = {
  grok: { tool: "grok-build", model: "grok-4.7" },
  flash: { tool: "deepseek", model: fireworksFlash },
  opus: { tool: "claude-code", model: "claude-opus-5-6" },
  sonnet: { tool: "claude-code", model: "claude-sonnet-5-6" },
  haiku: { tool: "claude-code", model: "claude-haiku-5-5" },
  astra: { tool: "codex", model: "gpt-6.3-astra" },
  sol: { tool: "codex", model: "gpt-6.2-sol" },
} as const satisfies Record<string, { readonly tool: HistoryTool; readonly model: string }>;

const latestVersions: Partial<Record<HistoryTool, string>> = {
  "claude-code": "2.4.0",
  codex: "0.150.0",
};

const olderVersions: Partial<Record<DemoMachineKey, Partial<Record<HistoryTool, string>>>> = {
  workstation: { "claude-code": "2.3.8" },
  devbox: { "claude-code": "2.3.8", codex: "0.149.0" },
};

export const demoToolVersion = (machine: DemoMachineKey, tool: HistoryTool) =>
  olderVersions[machine]?.[tool] ?? latestVersions[tool];

interface DemoStepResult {
  readonly output: string;
  readonly note?: string;
  readonly weight?: number;
}

export type DemoStep = DemoStepResult &
  (
    | { readonly command: string }
    | { readonly name: string; readonly input: Readonly<Record<string, string>> }
  );

export interface DemoTurn {
  readonly hoursAway?: number;
  readonly prompt: string;
  readonly steps?: ReadonlyArray<DemoStep>;
  readonly reply: string;
}

interface DemoHandover {
  readonly agent: keyof typeof demoAgents;
  readonly after: number;
  readonly minutes: number;
  readonly turn: DemoTurn;
}

export interface DemoEarlierCopy {
  readonly turns: number;
  readonly interruptedPrompt: string;
}

export interface DemoSession {
  readonly repository: string;
  readonly branch?: string;
  readonly machine: DemoMachineKey;
  readonly agent: keyof typeof demoAgents;
  readonly hoursAgo: number;
  readonly minutes: number;
  readonly turns: ReadonlyArray<DemoTurn>;
  readonly helper?: DemoTurn;
  readonly thread?: string;
  readonly handovers?: ReadonlyArray<DemoHandover>;
  readonly earlierCopy?: DemoEarlierCopy;
}

const day = 24;

const browserChecks = (page: string, issue: string): readonly DemoStep[] => [
  { command: `rg -l '${page}' tests`, output: `tests/${page}.spec.ts`, weight: 0.2 },
  { command: `pnpm test:e2e ${page} --project=desktop`, output: "8 passed", weight: 18 },
  {
    command: `pnpm test:e2e ${page} --project=phone`,
    output: `Exit code 1\n${issue}\n1 failed, 7 passed`,
    weight: 23,
  },
  { command: `pnpm test:e2e ${page} --project=phone --last-failed`, output: "1 passed", weight: 7 },
  { command: `pnpm test:e2e ${page}`, output: "16 passed", weight: 39 },
];

export const demoSessions: ReadonlyArray<DemoSession> = [
  {
    repository: "lilypad-api",
    branch: "fix/webhook-retries",
    machine: "macbook",
    agent: "opus",
    hoursAgo: 1.4,
    minutes: 24,
    turns: [
      {
        prompt:
          "A customer's endpoint was down for three days and we kept retrying their webhooks the whole time. Cap retries at 24 hours, then mark the delivery as failed so they can resend it from the dashboard.",
        steps: [
          {
            note: "I'll find where the next attempt is scheduled, and have a subagent check who reads a delivery's status.",
            command: "rg -n 'nextAttempt|maxAttempts' src/webhooks",
            output:
              "src/webhooks/deliver.ts:41:  const nextAttempt = backoff(delivery.attempts);\nsrc/webhooks/backoff.ts:7:export function backoff(attempts: number) {",
            weight: 0.4,
          },
          {
            name: "Agent",
            input: {
              description: "Find readers of a delivery's status",
              prompt:
                "Find every place that reads a webhook delivery's status, and say what each one does with a status it doesn't recognise.",
            },
            output: "The subagent is working in the background.",
            weight: 0.2,
          },
          {
            name: "Read",
            input: { file_path: "src/webhooks/deliver.ts" },
            output:
              "const response = await post(delivery);\n\nif (response.ok) {\n  return markDelivered(delivery);\n}\n\nconst nextAttempt = backoff(delivery.attempts);",
            weight: 0.2,
          },
          {
            name: "Edit",
            input: {
              file_path: "src/webhooks/deliver.test.ts",
              old_string: "});",
              new_string:
                "test('stops retrying a day after the first attempt', async () => {\n  const delivery = await failingFor({ hours: 24 });\n  expect(delivery.status).toBe('failed');\n});",
            },
            output: "Updated src/webhooks/deliver.test.ts.",
            note: "The limit belongs in `deliver.ts`. I'll write the test first.",
            weight: 0.3,
          },
          {
            command: "pnpm test src/webhooks",
            output:
              "Exit code 1\n ✓ src/webhooks/backoff.test.ts (4)\n ✗ src/webhooks/deliver.test.ts (6)\n   → stops retrying a day after the first attempt\n     expected 'pending' to be 'failed'",
            weight: 14,
          },
          {
            name: "Edit",
            input: {
              file_path: "src/webhooks/deliver.ts",
              old_string: "const nextAttempt = backoff(delivery.attempts);",
              new_string:
                "const nextAttempt = backoff(delivery.attempts);\n\nif (nextAttempt > addHours(delivery.createdAt, 24)) {\n  return markFailed(delivery);\n}",
            },
            output: "Updated src/webhooks/deliver.ts.",
            note: "It fails for the right reason. Now the change.",
            weight: 0.3,
          },
          {
            command: "pnpm test src/webhooks",
            output: " ✓ src/webhooks/backoff.test.ts (4)\n ✓ src/webhooks/deliver.test.ts (6)",
            weight: 15,
          },
          {
            command: "pnpm typecheck",
            output: "Found 0 errors.",
            weight: 9,
          },
          {
            command:
              "psql staging -c \"select count(*) from deliveries where status = 'pending' and created_at < now() - interval '1 day'\"",
            output: " count\n-------\n  1900",
            note: "I'll check what this does to deliveries that are already waiting.",
            weight: 1.5,
          },
        ],
        reply:
          "Deliveries now stop retrying 24 hours after their **first** attempt and move to `failed`.\n\n- `deliver.ts` compares the next attempt with the delivery's `createdAt`, so a slow queue can't stretch the limit.\n- Failed deliveries keep their payload, so **Resend** in the dashboard works as it does today.\n- I wrote the test first and watched it fail before the change.\n\nThere are 1,900 deliveries older than a day in the staging queue. They'll fail on their next attempt instead of retrying.",
      },
      {
        prompt: "What happens to a delivery that's in flight when it crosses the 24 hours?",
        steps: [
          {
            command: "sed -n '30,70p' src/webhooks/deliver.ts",
            output:
              "const response = await post(delivery);\n\nif (response.ok) {\n  return markDelivered(delivery);\n}\n\nconst nextAttempt = backoff(delivery.attempts);",
          },
        ],
        reply:
          "It finishes. The limit is only checked after an attempt fails, when the next one is scheduled. If the request that crosses the limit succeeds, the delivery is marked as delivered.\n\n```ts\nconst response = await post(delivery);\nif (response.ok) return markDelivered(delivery);\n```",
      },
      {
        prompt: "Good. Add a test for the edges and open a PR.",
        steps: [
          {
            name: "Edit",
            input: {
              file_path: "src/webhooks/deliver.test.ts",
              old_string: "failingFor({ hours: 24 })",
              new_string: "failingFor({ hours: 24, seconds })",
            },
            output: "Updated src/webhooks/deliver.test.ts.",
            weight: 0.3,
          },
          {
            command: "pnpm test src/webhooks",
            output: " ✓ src/webhooks/backoff.test.ts (4)\n ✓ src/webhooks/deliver.test.ts (8)",
            weight: 16,
          },
          {
            command: "git commit -am 'fix(webhooks): stop retrying a delivery after a day'",
            output:
              "[fix/webhook-retries 4be1d07] fix(webhooks): stop retrying a delivery after a day\n 2 files changed, 38 insertions(+), 3 deletions(-)",
            weight: 4,
          },
          {
            command: "git push -u origin fix/webhook-retries",
            output: "branch 'fix/webhook-retries' set up to track 'origin/fix/webhook-retries'.",
            weight: 2,
          },
          {
            command: "gh pr create --fill",
            output: "https://github.com/lily-pond/lilypad-api/pull/1284",
            weight: 2,
          },
          retries.step,
          resend.step,
          seedProblem.step,
          webhooksSaved,
        ],
        reply:
          "## Retry boundary\n\n1. Added tests around the cutoff.\n   - The first attempt starts the clock.\n   - An in-flight delivery can finish.\n2. Opened [pull request #1284](https://github.com/lilypad-hq/api/pull/1284).\n\n> A manual resend starts a new delivery.\n\n| Time since first attempt | Expected outcome | Result |\n| --- | --- | --- |\n| 23:59:59 | Try again | Passed |\n| 24:00:00 | Stop | Passed |\n| 24:00:01 | Stop | Passed |\n\nThe boundary cases are in `src/webhooks/delivery/retry/scheduling/tests/delivery-retry-cutoff.test.ts`.",
      },
    ],
    helper: {
      prompt:
        "Find every place that reads a webhook delivery's status, and say what each one does with a status it doesn't recognise.",
      steps: [
        {
          command: "rg -n 'delivery.status' src ../web/src",
          output:
            "src/webhooks/deliver.ts:55\nsrc/webhooks/resend.ts:12\n../web/src/settings/webhooks/DeliveryRow.tsx:31",
        },
      ],
      reply:
        "Three places read it. `resend.ts` accepts `failed` already. `DeliveryRow.tsx` shows a grey label for anything it doesn't know, so it needs a **Failed** label.",
    },
    thread: "Stop retrying webhooks after a day",
    handovers: [
      {
        agent: "sol",
        after: 14,
        minutes: 9,
        turn: {
          prompt:
            "You are the reviewer for the webhook retry limit. Check what happens to deliveries that are already older than a day when this ships.",
          steps: [
            {
              command: "rg -n 'createdAt' src/webhooks",
              output: "src/webhooks/deliver.ts:48\nsrc/webhooks/queue.ts:19",
            },
          ],
          reply:
            "One finding. Deliveries older than a day fail on their next attempt, so customers with a long outage get a burst of **Failed** emails. Send one summary per endpoint instead.",
        },
      },
      {
        agent: "haiku",
        after: 22,
        minutes: 4,
        turn: {
          prompt:
            "Add a **Failed** label to the delivery row in the web app, with a Resend button.",
          reply:
            "The row shows a red **Failed** label and keeps **Resend** beside it. The other labels haven't changed.",
        },
      },
      {
        agent: "sonnet",
        after: 31,
        minutes: 7,
        turn: {
          prompt:
            "Update the webhook guide to say that retries stop after 24 hours and how to resend a failed delivery.",
          reply:
            "The guide has a new **When we stop retrying** section, and the table of delivery states includes `failed`.",
        },
      },
    ],
  },
  {
    repository: "lilypad-web",
    branch: "feat/checkout-v2",
    machine: "studio",
    agent: "astra",
    hoursAgo: 2.2,
    minutes: 95,
    turns: [
      {
        prompt:
          "Split checkout into steps: address, delivery, payment. Keep the order summary visible the whole way through.",
        steps: [
          {
            command: "cat .agents/skills/checkout-forms/SKILL.md",
            output:
              "Keep entered details when moving between steps. Put validation errors beside each field. Check the checkout flow with the keyboard and on a phone.",
          },
          {
            command: "ls src/checkout",
            output: "CheckoutPage.tsx\nPaymentForm.tsx\nsteps.ts",
          },
          { command: "pnpm typecheck", output: "Found 0 errors." },
        ],
        reply:
          "Checkout has three steps, and the summary stays beside them on wide screens and above them on phones.\n\nEach step has its own address, such as `/checkout/delivery`, so Back returns to the previous step with everything still filled in.",
      },
      {
        hoursAway: 44,
        prompt: "Validate addresses as you leave each field instead of on submit.",
        steps: [
          {
            command: "cat .agents/skills/checkout-forms/SKILL.md",
            output:
              "Keep entered details between steps. Show errors beside fields. Test by keyboard and on a phone.",
          },
          {
            command: "pnpm test src/checkout",
            output: " ✓ src/checkout/CheckoutPage.test.tsx (9)",
          },
          checkout.step,
          checkoutStepsSaved,
        ],
        reply:
          "Each field is checked when you leave it, and again when you continue. An empty field you haven't touched doesn't show an error until you try to continue.",
      },
    ],
  },
  {
    repository: "fleetfrog",
    branch: "feat/demo-fleet",
    machine: "macbook",
    agent: "opus",
    hoursAgo: 4,
    minutes: 70,
    turns: [
      {
        prompt:
          "I want people to try the dashboard without pairing anything. Run the hub with a demo fleet that behaves like real machines.",
        steps: [
          { name: "Skill", input: { skill: "demo-data" }, output: "Launching skill: demo-data" },
          { command: "cargo test --locked", output: "test result: ok. 214 passed; 0 failed" },
          { command: "pnpm verify", output: " Tasks:    38 successful, 38 total" },
        ],
        reply:
          "Set `FLEETFROG_DEMO=1` and the hub starts with five simulated machines. They connect through the same protocol as real agents, so fetching, pulling and cloning all work.\n\nNothing is saved when the hub stops.",
      },
    ],
    helper: {
      prompt: "List what an agent sends in the first minute after it connects, in order.",
      reply:
        "1. `Connect` with the machine's details\n2. A discovery scan of every folder\n3. A usage reading, then one each minute\n4. A heartbeat every 15 seconds",
    },
  },
  {
    repository: "terraform-modules",
    machine: "devbox",
    agent: "flash",
    hoursAgo: 6,
    minutes: 52,
    turns: [
      {
        prompt: "Upgrade the EKS module to 1.34 and move the node groups to Graviton.",
        steps: [
          { command: "terraform validate", output: "Success! The configuration is valid." },
          {
            command: "terraform plan -target=module.eks",
            output: "Plan: 2 to add, 1 to change, 2 to destroy.",
          },
          nodeUpgradeSaved,
        ],
        reply:
          "The module is on 1.34 and both node groups use `m8g.large`.\n\nThe plan **replaces** the node groups instead of changing them. Add the new groups first, drain the old ones, then remove them. I haven't applied anything.",
      },
    ],
  },
  {
    repository: "homelab",
    machine: "homelab",
    agent: "sonnet",
    hoursAgo: 9,
    minutes: 34,
    turns: [
      {
        prompt: "Immich runs out of memory during face detection. Move it to its own VM.",
        steps: [
          {
            command: "docker stats --no-stream immich-ml",
            output: "immich-ml   212.4%   7.61GiB / 8GiB   95.1%",
          },
        ],
        reply:
          "`stacks/immich` now targets a VM with 12 GB of memory. The library stays on the NAS, so only the database and thumbnails move.\n\nTo switch over: stop the old stack, copy the Postgres volume, then start the new one.",
      },
      {
        hoursAway: 74,
        prompt: "It's been on the new VM for three days. Has it come close to running out?",
        steps: [
          {
            command: "docker stats --no-stream immich-ml",
            output: "immich-ml   38.2%   6.94GiB / 12GiB   57.8%",
          },
        ],
        reply:
          "No. The highest reading in three days was 8.3 GB of the 12 GB, during the first full scan. It has stayed under 7 GB since.",
      },
    ],
  },
  {
    repository: "design-system",
    machine: "macbook",
    agent: "grok",
    hoursAgo: 20,
    minutes: 41,
    turns: [
      {
        prompt: "Rename the colour tokens by role instead of by shade.",
        steps: [{ command: "rg -c 'gray-' src | wc -l", output: "86" }],
        reply:
          "Tokens now say what they're for, such as `ink-muted` and `surface-raised`. The old names still work and log a warning in development, so apps can move over one at a time.",
      },
    ],
  },
  {
    repository: "lilypad-api",
    branch: "feat/rate-limits",
    machine: "devbox",
    agent: "astra",
    hoursAgo: 1.2 * day,
    minutes: 88,
    turns: [
      {
        prompt: "Rate limit by API key. The limit has to hold across all of our instances.",
        steps: [
          {
            command: "cat .agents/skills/limits/SKILL.md",
            output: "Check the request limit across instances. Exercise expiry with a test clock.",
          },
          {
            command: "pnpm test src/limits",
            output: " ✓ src/limits/rateLimit.test.ts (7)",
          },
        ],
        reply:
          "Each key gets 600 requests a minute, counted in Redis with a sliding window. A request over the limit gets a `429` with `Retry-After`.\n\nIf Redis is down, requests go through and the API logs a warning. Tell me if you'd rather refuse them.",
      },
    ],
  },
  {
    repository: "recipe-box",
    machine: "macbook",
    agent: "sonnet",
    hoursAgo: 1.3 * day,
    minutes: 57,
    turns: [
      {
        prompt: "Add a meal planner: a week at a time, and I can drag recipes onto days.",
        steps: [{ command: "pnpm test", output: " ✓ 48 passed" }],
        reply:
          "The planner shows Monday to Sunday. Drag a recipe onto a day, or use **Add to day** in its menu if you're on a phone.\n\nThe shopping list adds up ingredients for the whole week.",
      },
    ],
  },
  {
    repository: "effect",
    machine: "macbook",
    agent: "opus",
    hoursAgo: 2 * day,
    minutes: 63,
    turns: [
      {
        prompt:
          "Stream.timeout drops the last element when the source ends at the same moment. Find out why.",
        steps: [
          {
            command: "pnpm vitest run packages/effect/test/Stream.test.ts -t timeout",
            output: "Exit code 1\n ✗ keeps the final element when the source ends on the deadline",
          },
        ],
        reply:
          "The deadline and the final pull race, and the timeout wins ties. The pull has already taken the element by then, so it's lost.\n\nChecking the pull's result before giving up fixes it. I have a failing test and a four-line change.",
      },
    ],
  },
  {
    repository: "ops-runbooks",
    machine: "devbox",
    agent: "haiku",
    hoursAgo: 2.3 * day,
    minutes: 12,
    turns: [
      {
        prompt: "Turn my notes from last night's queue backlog into a runbook.",
        reply:
          "I wrote `runbooks/queue-backlog.md`: how to tell a backlog from a stuck worker, how to add workers, and when to pause imports. I left the escalation contact blank because your notes don't name one.",
      },
    ],
  },
  {
    repository: "lilypad-mobile",
    machine: "macbook",
    agent: "sol",
    hoursAgo: 2.6 * day,
    minutes: 38,
    turns: [
      {
        prompt: "The app shows a blank screen when it resumes with an expired session.",
        steps: [{ command: "pnpm test session", output: " ✓ src/session/resume.test.ts (5)" }],
        reply:
          "The app tried to load the home screen before the refresh finished. It now waits for the refresh, and goes to sign-in if that fails.",
      },
    ],
  },
  {
    repository: "fleetfrog",
    branch: "fix/sticky-header",
    machine: "studio",
    agent: "astra",
    hoursAgo: 3.1 * day,
    minutes: 104,
    turns: [
      {
        prompt: "The grid's header scrolls away. Keep it in view.",
        steps: [{ command: "pnpm test:e2e --grep header", output: "  1 passed (4.2s)" }],
        reply:
          "The header stays at the top while the rows scroll beneath it, including when you scroll sideways. A browser test covers both directions.",
      },
    ],
  },
  {
    repository: "blog",
    machine: "macbook",
    agent: "opus",
    hoursAgo: 3.4 * day,
    minutes: 26,
    turns: [
      {
        prompt: "Edit my draft about running one dashboard for every machine. Keep my voice.",
        reply:
          "I cut about a fifth, mostly the setup before you get to the point. The opening now starts with the stash you lost on the old laptop. I left your jokes alone.",
      },
    ],
  },
  {
    repository: "lilypad-api",
    branch: "fix/webhook-retries",
    machine: "macbook",
    agent: "opus",
    hoursAgo: 4.2 * day,
    minutes: 45,
    turns: [
      {
        prompt: "Listing invoices for a big customer takes four seconds. Make it fast.",
        steps: [
          {
            command: "psql -f explain.sql",
            output: "Seq Scan on invoices  (actual time=0.03..3812.44 rows=212 loops=1)",
          },
        ],
        reply:
          "The query read every invoice to find one customer's. An index on `(customer_id, created_at)` takes it from 3.8 seconds to 6 ms.\n\nThe migration builds the index concurrently, so it doesn't lock the table.",
      },
      {
        prompt: "Do any of the other lists have the same problem?",
        steps: [
          {
            command: "rg -n 'where customer_id' src --type sql",
            output:
              "src/payments/list.sql:4:where customer_id = $1\nsrc/refunds/list.sql:4:where customer_id = $1",
          },
        ],
        reply:
          "Two do. Payments and refunds both filter by customer without an index. Refunds is still small, but payments already takes 1.9 seconds for your largest customer.",
      },
      {
        prompt: "Index both, and check the migration on a copy of production first.",
        steps: [
          {
            command: "pnpm db:migrate --database staging-copy",
            output: "Applied 0042_customer_indexes in 3m 12s",
          },
        ],
        reply:
          "Both lists now answer in under 10 ms on the copy. The migration took three minutes there and didn't block any writes.",
      },
    ],
    earlierCopy: {
      turns: 2,
      interruptedPrompt: "Does the export of invoices use the new index too?",
    },
  },
  {
    repository: "lilypad-api",
    machine: "devbox",
    agent: "sonnet",
    hoursAgo: 4.6 * day,
    minutes: 18,
    turns: [
      {
        prompt: "Sign our webhooks, so customers can check that a delivery came from us.",
        steps: [
          {
            name: "Edit",
            input: {
              file_path: "src/webhooks/deliver.ts",
              old_string: "const response = await post(delivery);",
              new_string:
                "const signature = sign(delivery.payload, endpoint.secret);\nconst response = await post(delivery, { signature });",
            },
            output: "Updated src/webhooks/deliver.ts.",
            weight: 0.3,
          },
          {
            command: "pnpm test src/webhooks",
            output: " ✓ src/webhooks/backoff.test.ts (4)\n ✓ src/webhooks/deliver.test.ts (5)",
            weight: 14,
          },
        ],
        reply:
          "Each delivery now carries a `Lilypad-Signature` header, made from the payload and the endpoint's own secret.",
      },
    ],
  },
  {
    repository: "lilypad-web",
    machine: "macbook",
    agent: "sonnet",
    hoursAgo: 5 * day,
    minutes: 22,
    turns: [
      {
        prompt:
          "Act as the implementation sub-agent for this task.\n\nFocus jumps to the top of the page when the invite dialog closes.",
        reply:
          "Closing the dialog now returns focus to the button that opened it. If that button is gone, focus goes to the list's heading.",
      },
    ],
  },
  {
    repository: "home-assistant",
    machine: "homelab",
    agent: "haiku",
    hoursAgo: 5.5 * day,
    minutes: 9,
    turns: [
      {
        prompt: "Why does my hallway light turn on at sunset when the automation is off?",
        reply:
          "A second automation, **Evening lights**, includes the hallway through its area. Turn that one off, or take the light out of the Hallway area.",
      },
    ],
  },
  {
    repository: "terraform-modules",
    machine: "workstation",
    agent: "sol",
    hoursAgo: 6.2 * day,
    minutes: 31,
    turns: [
      {
        prompt: "Our log buckets grow forever. Add lifecycle rules.",
        reply:
          "Logs move to infrequent access after 30 days and are deleted after a year. Audit logs are kept for seven years, as the tags say.",
      },
    ],
  },
  {
    repository: "fleetfrog",
    branch: "feat/trash-sizes",
    machine: "workstation",
    agent: "opus",
    hoursAgo: 7.3 * day,
    minutes: 82,
    turns: [
      {
        prompt: "Before switching branches, offer to stash what's changed.",
        steps: [{ command: "cargo test --locked switch", output: "test result: ok. 11 passed" }],
        reply:
          "**Stash and switch** saves your changes under the branch's name first. If the switch fails, the stash is put back, so you're never left halfway.",
      },
    ],
  },
  {
    repository: "design-system",
    branch: "feat/tokens-v2",
    machine: "studio",
    agent: "astra",
    hoursAgo: 8.4 * day,
    minutes: 36,
    turns: [
      {
        prompt: "Add a compact size to Select for dense tables.",
        reply:
          '`size="compact"` is 28 px high with the same text size. The target is still 40 px on touch screens.',
      },
    ],
  },
  {
    repository: "lilypad-mobile",
    machine: "studio",
    agent: "opus",
    hoursAgo: 9.1 * day,
    minutes: 74,
    turns: [
      {
        prompt: "Queue receipts while the phone is offline and send them when it reconnects.",
        steps: [{ command: "pnpm test receipts", output: " ✓ src/receipts/queue.test.ts (8)" }],
        reply:
          "Receipts are saved on the phone first, then sent in order. Each has an idempotency key, so a retry can't send one twice.",
      },
    ],
  },
  {
    repository: "homelab",
    machine: "workstation",
    agent: "sonnet",
    hoursAgo: 10.5 * day,
    minutes: 28,
    turns: [
      {
        prompt: "Back up Postgres every night and tell me if one fails.",
        reply:
          "A timer dumps each database at 02:00 and keeps 14 days. It pings a health check when it finishes, so you hear about a night that didn't run as well as one that failed.",
      },
    ],
  },
  {
    repository: "lilypad-api",
    machine: "studio",
    agent: "sol",
    hoursAgo: 11.3 * day,
    minutes: 33,
    turns: [
      {
        prompt: "Return a 409 when someone reuses an idempotency key with a different body.",
        steps: [
          { command: "pnpm test idempotency", output: "12 passed", weight: 18 },
          { command: "git diff --check", output: "", weight: 0.2 },
        ],
        reply:
          "The API stores a hash of the request with each key. The same body gets the original response, and a different one gets a `409` that names the key.",
      },
    ],
  },
  {
    repository: "recipe-box",
    machine: "studio",
    agent: "haiku",
    hoursAgo: 12.7 * day,
    minutes: 14,
    turns: [
      {
        prompt: "Scale ingredients when I change the number of servings.",
        reply:
          "Quantities scale and round to something you can measure, so 1.33 cups shows as 1⅓. Pinches stay pinches.",
      },
    ],
  },
  {
    repository: "lilypad-web",
    machine: "devbox",
    agent: "opus",
    hoursAgo: 13.6 * day,
    minutes: 66,
    turns: [
      {
        prompt: "Show plan limits on the billing page, with a warning when someone's close.",
        steps: browserChecks("billing", "The upgrade link overlaps the usage bar."),
        reply:
          "Each limit shows what's used and what's left. It turns amber at 80%, with a link to compare plans.",
      },
    ],
  },
  {
    repository: "fleetfrog",
    machine: "devbox",
    agent: "sol",
    hoursAgo: 15.2 * day,
    minutes: 49,
    turns: [
      {
        prompt: "Hide the update banner once every agent is on the new version.",
        steps: [
          { command: "pnpm test versions", output: "18 passed", weight: 18 },
          { command: "git diff --check", output: "", weight: 0.2 },
        ],
        reply:
          "The banner goes when the last agent reconnects with the new version. An agent that's offline is listed by name, so you know what's left.",
      },
    ],
  },
  {
    repository: "terraform-modules",
    machine: "devbox",
    agent: "astra",
    hoursAgo: 16.8 * day,
    minutes: 58,
    turns: [
      {
        prompt: "Tag every resource with its cost centre.",
        reply:
          "The provider's default tags cover everything except the autoscaled instances, which need them on the launch template. Both are done, and a policy check fails a plan that misses one.",
      },
    ],
  },
  {
    repository: "effect",
    machine: "workstation",
    agent: "sol",
    hoursAgo: 18.1 * day,
    minutes: 24,
    turns: [
      {
        prompt: "Explain how Layer memoisation decides that two layers are the same.",
        reply:
          "By reference. Two calls to a function that returns a layer give you two layers, and both are built. Store the layer in a constant to share it.",
      },
    ],
  },
  {
    repository: "lilypad-mobile",
    machine: "macbook",
    agent: "opus",
    hoursAgo: 19.5 * day,
    minutes: 43,
    turns: [
      {
        prompt: "The Android back gesture closes the app from the payment sheet.",
        reply:
          "Back now closes the sheet first. While a payment is going through it does nothing, so nobody leaves halfway.",
      },
    ],
  },
  {
    repository: "ops-runbooks",
    machine: "macbook",
    agent: "sonnet",
    hoursAgo: 21.4 * day,
    minutes: 37,
    turns: [
      {
        prompt: "Write up the database failover drill, with the times we measured.",
        reply:
          "The drill took 74 seconds from failover to the first successful write. I split the steps into what's automatic and what on-call does, and listed the two alerts that fired late.",
      },
    ],
  },
  {
    repository: "lilypad-api",
    machine: "devbox",
    agent: "opus",
    hoursAgo: 23.2 * day,
    minutes: 77,
    turns: [
      {
        prompt: "Upgrade the Postgres driver. The changelog mentions numeric types.",
        steps: [{ command: "pnpm test", output: " ✓ 612 passed" }],
        reply:
          "Numeric columns now arrive as strings. We use them for money in four places, and each now parses to cents where it reads the row. All 612 tests pass.",
      },
    ],
  },
  {
    repository: "homelab",
    machine: "macbook",
    agent: "astra",
    hoursAgo: 25 * day,
    minutes: 40,
    turns: [
      {
        prompt: "Make a Grafana dashboard for the UPS.",
        steps: [
          { command: "pnpm test dashboard", output: "4 passed", weight: 18 },
          { command: "git diff --check", output: "", weight: 0.2 },
        ],
        reply:
          "It shows load, battery charge and minutes left, and marks each outage. An alert fires when there's under ten minutes left.",
      },
    ],
  },
  {
    repository: "lilypad-web",
    machine: "studio",
    agent: "astra",
    hoursAgo: 27.3 * day,
    minutes: 91,
    turns: [
      {
        prompt: "Move the dashboard charts to the new colour tokens and check them in dark mode.",
        steps: browserChecks("charts", "The legend clips the last label in dark mode."),
        reply:
          "All nine charts use the new tokens. Two series were too close in dark mode, so I swapped teal for amber in the second one.",
      },
    ],
  },
  {
    repository: "fleetfrog",
    machine: "macbook",
    agent: "opus",
    hoursAgo: 29.6 * day,
    minutes: 86,
    turns: [
      {
        prompt: "Show how much space the Trash takes up on each machine.",
        reply:
          "The agent measures each folder as it moves to the Trash, so nothing is walked again later. The total shows beside **Empty trash**.",
      },
    ],
  },
  {
    repository: "design-system",
    machine: "workstation",
    agent: "sonnet",
    hoursAgo: 32.4 * day,
    minutes: 19,
    turns: [
      {
        prompt: "The focus ring is hard to see in dark mode.",
        steps: browserChecks("controls", "The focus ring blends into the dark background."),
        reply:
          "It was 2.1:1 against the raised surface. The new ring is 4.6:1 on every surface we have.",
      },
      {
        prompt: "Check the focus order too.",
        steps: [{ command: "pnpm test focus", output: "28 passed", weight: 12 }],
        reply: "The focus order follows the controls from left to right.",
      },
    ],
  },
  {
    repository: "lilypad-mobile",
    machine: "studio",
    agent: "astra",
    hoursAgo: 35.7 * day,
    minutes: 69,
    turns: [
      {
        prompt: "Update the Expo SDK and fix what breaks.",
        steps: [
          { command: "pnpm test mobile", output: "71 passed", weight: 18 },
          { command: "git diff --check", output: "", weight: 0.2 },
        ],
        reply:
          "Two things broke: the splash screen's config moved, and one camera permission has a new name. Both platforms build and start.",
      },
      {
        prompt: "Try a cold start on both platforms.",
        steps: [{ command: "pnpm test:launch", output: "2 passed", weight: 12 }],
        reply: "Both apps opened on the home screen.",
      },
    ],
  },
  {
    repository: "homelab",
    machine: "homelab",
    agent: "opus",
    hoursAgo: 38.9 * day,
    minutes: 51,
    turns: [
      {
        prompt: "Renew certificates with DNS challenges so nothing needs port 80.",
        reply:
          "Caddy now proves ownership with a DNS record. Port 80 is closed, and I forced one renewal to check it works.",
      },
    ],
  },
  {
    repository: "lilypad-api",
    machine: "macbook",
    agent: "astra",
    hoursAgo: 42.3 * day,
    minutes: 60,
    turns: [
      {
        prompt: "Log queries slower than 200 ms, without logging customer data.",
        steps: [
          { command: "pnpm test query-log", output: "14 passed", weight: 18 },
          { command: "git diff --check", output: "", weight: 0.2 },
        ],
        reply:
          "Slow queries log their text with placeholders, how long they took and the route. Parameters are never logged.",
      },
      {
        prompt: "Does it hide parameters on a failed query too?",
        steps: [{ command: "pnpm test query-error", output: "5 passed", weight: 12 }],
        reply: "The error log also omits the values.",
      },
    ],
  },
  {
    repository: "blog",
    machine: "studio",
    agent: "haiku",
    hoursAgo: 46.1 * day,
    minutes: 11,
    turns: [
      {
        prompt: "Add an RSS feed with full posts.",
        reply:
          "The feed is at `/rss.xml` with the 20 newest posts in full. Images use full addresses.",
      },
    ],
  },
  {
    repository: "lilypad-web",
    machine: "macbook",
    agent: "opus",
    hoursAgo: 50.5 * day,
    minutes: 72,
    turns: [
      {
        prompt: "The first load is 1.4 MB. Find what we don't need up front.",
        steps: browserChecks("onboarding", "The checklist is missing on a slow connection."),
        reply:
          "The onboarding checklist pulled in the whole chart library. Loading it when it opens takes the first load to 610 KB.",
      },
      {
        prompt: "Check the bundle size in CI from now on.",
        steps: [{ command: "pnpm size", output: "610 kB of 700 kB", weight: 12 }],
        reply: "The build now fails when the initial bundle exceeds 700 kB.",
      },
    ],
  },
  {
    repository: "recipe-box",
    machine: "macbook",
    agent: "sonnet",
    hoursAgo: 54.2 * day,
    minutes: 46,
    turns: [
      {
        prompt: "Import a recipe from a URL.",
        steps: browserChecks("import", "The import button is outside the viewport."),
        reply:
          "Paste an address and it reads the recipe's structured data. Sites without any fall back to the page's headings, and you can fix the result before you save it.",
      },
      {
        prompt: "What happens if the URL redirects?",
        steps: [{ command: "pnpm test redirects", output: "9 passed", weight: 12 }],
        reply: "The importer follows up to five redirects.",
      },
    ],
  },
];
