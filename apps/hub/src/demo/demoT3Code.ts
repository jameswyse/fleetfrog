import { T3ThreadAnswer } from "@fleetfrog/protocol/domain/t3Code";

import { demoSessions } from "./demoSessionData.ts";
import { uuidFrom } from "./demoWorld.ts";

import type { DemoMachineKey } from "./demoFleetData.ts";
import type { DemoSession } from "./demoSessionData.ts";

export const demoT3CodeVersion = "0.1.17";

type SessionPlace = Pick<DemoSession, "machine" | "repository" | "hoursAgo">;

export const demoSessionId = ({ machine, repository, hoursAgo }: SessionPlace) =>
  uuidFrom("session", machine, repository, String(hoursAgo));

export const demoThreadId = (session: SessionPlace) => uuidFrom("thread", demoSessionId(session));

export const hasDemoT3Code = (machine: DemoMachineKey) =>
  demoSessions.some((session) => session.machine === machine && session.thread !== undefined);

export function answerDemoThread(thread: string) {
  const session = demoSessions.find((demo) => demoThreadId(demo) === thread);

  return session?.thread === undefined
    ? T3ThreadAnswer.cases.Missing.make({ thread })
    : T3ThreadAnswer.cases.Read.make({
        thread,
        title: session.thread,
        link: `https://app.t3.codes/threads/${uuidFrom("t3-code", session.machine)}/${thread}`,
      });
}
