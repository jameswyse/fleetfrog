interface HubCheck {
  readonly version: string;
  readonly age: string;
  readonly firstThisWeek: boolean;
  readonly firstThisMonth: boolean;
}

interface State {
  readonly storage: {
    readonly sql: { readonly exec: (sql: string, ...values: Array<string | number>) => object };
  };
}

export interface HubChecksNamespace {
  readonly getByName: (name: string) => {
    readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  };
}

const maximumLength = 200;
const release = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/u;
const ages: ReadonlyArray<unknown> = ["first-week", "first-month", "older"];

function isHubCheck(value: unknown): value is HubCheck {
  return (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    typeof value.version === "string" &&
    release.test(value.version) &&
    "age" in value &&
    ages.includes(value.age) &&
    "firstThisWeek" in value &&
    typeof value.firstThisWeek === "boolean" &&
    "firstThisMonth" in value &&
    typeof value.firstThisMonth === "boolean"
  );
}

export async function readHubCheck(request: Request): Promise<HubCheck | null> {
  if (Number(request.headers.get("content-length") ?? Infinity) > maximumLength) {
    return null;
  }

  const value: unknown = await request.json().catch(() => null);

  return isHubCheck(value) ? value : null;
}

export async function countHubCheck(checks: HubChecksNamespace, check: HubCheck): Promise<void> {
  await checks
    .getByName("all")
    .fetch("https://hub-checks", { method: "POST", body: JSON.stringify(check) });
}

export class HubChecks {
  readonly #sql: State["storage"]["sql"];

  constructor({ storage }: State) {
    this.#sql = storage.sql;
    this.#sql.exec(`CREATE TABLE IF NOT EXISTS hub_checks (
      day TEXT NOT NULL,
      version TEXT NOT NULL,
      age TEXT NOT NULL,
      hubs INTEGER NOT NULL,
      first_this_week INTEGER NOT NULL,
      first_this_month INTEGER NOT NULL,
      PRIMARY KEY (day, version, age)
    ) WITHOUT ROWID`);
  }

  async fetch(request: Request): Promise<Response> {
    const check: unknown = await request.json();

    if (!isHubCheck(check)) {
      return new Response(null, { status: 400 });
    }

    this.#sql.exec(
      `INSERT INTO hub_checks (day, version, age, hubs, first_this_week, first_this_month)
       VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT (day, version, age) DO UPDATE SET
         hubs = hubs + 1,
         first_this_week = first_this_week + excluded.first_this_week,
         first_this_month = first_this_month + excluded.first_this_month`,
      new Date().toISOString().slice(0, 10),
      check.version,
      check.age,
      Number(check.firstThisWeek),
      Number(check.firstThisMonth),
    );

    return new Response(null, { status: 204 });
  }
}
