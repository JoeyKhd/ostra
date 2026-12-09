import { boxResources } from "@ostra/adapter-executor-docker";
import { SERVICE_CAPABILITIES } from "@ostra/adapter-sdk";
import { boxIdSchema, leaseEpochSchema, sessionIdSchema, taskIdSchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";
import { serviceContainer } from "./pod.ts";

// The pre-launch security review's box F10 (2026-12-09): an environment's service is code the
// agent can reach and drive (a database's own functions run commands), so on both executors its
// container drops every capability but the five a database's entrypoint needs. `docker` kept
// Docker's default set, `NET_RAW` among it, while `kubernetes` already dropped them: runner parity.

const service = { name: "postgres", image: "postgres:18", port: 5432, variables: [], healthCheck: null };

describe("a service's capabilities on both executors (F-094)", () => {
  it("F-094/c2: a service's container drops every capability but the same five on docker and kubernetes, NET_RAW never among them", () => {
    const docker = boxResources(
      {
        taskId: taskIdSchema.parse("0196f1a0-task-caps"),
        sessionId: sessionIdSchema.parse("0196f1a0-session-caps"),
        boxId: boxIdSchema.parse("0196f1a0-box-caps"),
        leaseEpoch: leaseEpochSchema.parse(1),
        serverUrl: "http://ostra-server:8787",
        baseImage: null,
        tokenDir: "/var/lib/ostra-runner/boxes/0196f1a0-box-caps",
        services: [{ name: service.name, image: service.image, port: service.port, variables: [], healthCheck: null }],
      },
      { images: { base: "ostra/base:0.0.0", runner: "ostra/runner:0.0.0" } },
    ).services[0]?.body.HostConfig;
    const pod = serviceContainer(service, { cpuMillis: 1000, memoryMiB: 1024 }).securityContext;

    expect(docker?.["CapDrop"]).toEqual(["ALL"]);
    expect(docker?.["CapAdd"]).toEqual([...SERVICE_CAPABILITIES]);
    expect(docker?.["SecurityOpt"]).toEqual(["no-new-privileges:true"]);
    expect(pod?.capabilities).toEqual({ drop: ["ALL"], add: [...SERVICE_CAPABILITIES] });
    expect(pod?.allowPrivilegeEscalation).toBe(false);
    expect(SERVICE_CAPABILITIES).not.toContain("NET_RAW");
    expect(SERVICE_CAPABILITIES).not.toContain("NET_ADMIN");
    expect(SERVICE_CAPABILITIES).not.toContain("SYS_ADMIN");
  });
});
