interface TestSample {
  readonly timestamp: string;
  readonly cores?: number;
  readonly filesystemGb?: number;
}

interface TestVm {
  readonly name: string;
  readonly status?: string;
  readonly cpus?: number;
  readonly memoryBytes?: number;
  readonly samples?: ReadonlyArray<TestSample> | null;
}

const failure = (status: number, error: string, waitSeconds?: number) =>
  Response.json(
    { error, trace_id: "4bf92f3577b34da6a3ce929d0e0e4736" },
    {
      status,
      ...(waitSeconds !== undefined && { headers: { "retry-after": String(waitSeconds) } }),
    },
  );

export function testExeDev(token: string, vms: Array<TestVm>) {
  const requests: Array<{
    readonly command: string;
    readonly method: string;
    readonly redirect: string;
  }> = [];

  let refuse: ((command: string) => Response | Promise<Response> | null) | null = null;

  const list = () =>
    Response.json({
      vms: vms.map(({ name, status = "running", cpus, memoryBytes }) => ({
        vm_name: name,
        status,
        type: "dedicated",
        region: "syd",
        region_display: "Sydney, Australia",
        https_url: `https://${name}.exe.xyz`,
        ssh_dest: `${name}.exe.xyz`,
        shared_emails: ["gardener@example.com"],
        share_links: [{ token: "share-secret" }],
        ...(cpus !== undefined && { allocated_cpus: cpus }),
        ...(memoryBytes !== undefined && { memory_capacity_bytes: memoryBytes }),
      })),
    });

  const stat = (name: string) => {
    const vm = vms.find((candidate) => candidate.name === name);

    if (vm === undefined) {
      return failure(422, `VM "${name}" not found`);
    }

    return Response.json({
      name,
      status: vm.status ?? "running",
      range: "24h",
      points:
        vm.samples?.map(({ timestamp, cores = 0.5, filesystemGb = 20 }) => ({
          timestamp,
          vm_name: name,
          cpu_cores: cores,
          cpu_nominal: 2,
          mem_used_bytes: 1_073_741_824,
          mem_total_bytes: 4_294_967_296,
          disk_size_gb: 21.5,
          disk_used_gb: 6.1,
          fs_used_gb: filesystemGb / 4,
          fs_total_gb: filesystemGb,
        })) ?? null,
    });
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const command = await request.text();

    requests.push({ command, method: request.method, redirect: request.redirect });

    if (request.headers.get("authorization") !== `Bearer ${token}`) {
      return failure(401, "invalid token");
    }

    const refused = await refuse?.(command);

    if (refused) {
      return refused;
    }

    if (command === "ls") {
      return list();
    }

    const name = /^stat (?<name>[a-z0-9-]+)$/.exec(command)?.groups?.name;

    return name === undefined ? failure(404, "unknown command") : stat(name);
  };

  return {
    key: token,
    fetch,
    requests,
    vms,
    refuseWith: (status: number, onlyCommand?: string, waitSeconds?: number) => {
      refuse = (command) =>
        onlyCommand === undefined || command.startsWith(onlyCommand)
          ? failure(status, "refused", waitSeconds)
          : null;
    },
    neverAnswer: (onlyCommand: string) => {
      refuse = (command) =>
        command.startsWith(onlyCommand) ? Promise.withResolvers<Response>().promise : null;
    },
    answerAgain: () => {
      refuse = null;
    },
  };
}
