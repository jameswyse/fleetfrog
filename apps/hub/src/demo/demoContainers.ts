import { DateTime } from "effect";

import type { Container, ContainerReading } from "@fleetfrog/protocol/domain/containers";

import type { DemoMachineKey } from "./demoFleetData.ts";

const services = [
  ["api", "ghcr.io/lilypad/api:2.4", 8080],
  ["worker", "ghcr.io/lilypad/worker:2.4", null],
  ["db", "postgres:17-alpine", 5432],
  ["cache", "redis:7-alpine", 6379],
  ["web", "nginx:alpine", 80],
  ["mail", "axllent/mailpit:latest", 8025],
] as const;

export function demoContainers(machine: DemoMachineKey, now: DateTime.Utc): ContainerReading {
  if (machine === "dns-primary") {
    return { _tag: "Missing" };
  }

  if (machine === "macbook") {
    return { _tag: "Unavailable" };
  }

  const projects = {
    studio: ["lilypad", "recipe-box"],
    workstation: ["payments", "search"],
    homelab: ["photos", "music", "dashboard", "metrics"],
    devbox: ["orders", "reports", "checkout", "garden"],
    nas: ["archive", "media"],
    "dns-backup": [],
  }[machine];

  const created = Math.floor(DateTime.toEpochMillis(now) / 1000) - 648000;

  const containers = projects.flatMap((project) =>
    services.map(([service, image, port], i): Container => {
      const name = project + "-" + service + "-1";

      return {
        name,
        id: machine + "-" + name,
        project,
        service,
        image,
        imageId: "image-" + service,
        update: {
          status:
            service === "web" || (service === "db" && machine === "nas")
              ? "available"
              : service === "worker"
                ? "signIn"
                : "current",
          checkedAt: now,
          managedBy: machine === "nas" && service === "web" ? "Arcane" : null,
        },
        size: (i + 1) * 1800000,
        created: created + i,
        state:
          name === "payments-worker-1" ? "restarting" : service === "mail" ? "exited" : "running",
        ...(service === "mail" && {
          exitCode: 0,
          stoppedAt: new Date(created * 1000).toISOString(),
        }),
        health: name === "lilypad-api-1" ? "unhealthy" : service === "db" ? "healthy" : null,
        ports: port ? [`${port} → ${port}/tcp`] : [],
        volumes: service === "db" ? [project + "_data"] : [],
        networks: [project + "_default"],
      };
    }),
  );

  return {
    _tag: "Ready",
    inventory: {
      imageBytes: projects.length ? 1085000000 : 750000000,
      containers,
      images: [
        ...services.map(([service, tag], i) => ({
          id: "image-" + service,
          created,
          tags: [tag],
          size: (i + 1) * 45000000,
        })),
        ...projects.slice(0, 1).map((name) => ({
          id: "sha256:60b77e957cf7",
          origin: name === "lilypad" ? ("built" as const) : ("registry" as const),
          tags: ["ghcr.io/" + name + "/api:2.3"],
          created,
          size: 368000000,
        })),
      ],
      networks: [
        ...projects.map((name) => ({ id: name, name: name + "_default", driver: "bridge" })),
        ...projects
          .slice(0, 1)
          .map((name) => ({ id: "old-" + name, name: name + "_staging", driver: "bridge" })),
      ],
      volumes: [
        ...projects.map((name) => ({ name: name + "_data", driver: "local", size: 620000000 })),
        ...projects.slice(0, 1).map((name) => ({
          name: name + "_db_backup",
          driver: "local",
          size: 2450000000,
          createdAt: new Date(created * 1000).toISOString(),
        })),
      ],
    },
  };
}
