// @ostra/adapter-executor-docker: the `docker` executor (ADR 0029). The runner creates and removes
// boxes on the Engine API (`createDockerBoxes`); inside each box the sidecar runs the task with
// `DockerExecutor`, reaching the agent's container through the bridge to the box's init.
export { DockerExecutor } from "./docker-executor.ts";
export type { DockerExecutorOptions, DockerPoolHalf } from "./docker-executor.ts";
export { AGENT_UID, BOX_PIDS_LIMIT, BRIDGE_PORT, boxResources, createDockerBoxes, DEFAULT_EGRESS_NETWORK, DEFAULT_FIXED_LIMITS, dockerCapacity, limitsHostConfig, SIDECAR_DATA_DIR, SIDECAR_GID, SIDECAR_UID, TASK_ROOT, WAIT_POLL_MS } from "./boxes.ts";
export type { BoxImages, BoxInput, BoxOptions, BoxResources, CapacitySettings, ContainerSpec, CreatedDockerBox, DockerBoxes, EngineInfo, FixedLimits, InspectedLimits, Resources } from "./boxes.ts";
export { createEngine, engineAddressFrom, ENGINE_API_VERSION, registryAuthHeader, registryHostOf } from "./engine.ts";
export type { Engine, EngineAddress, EngineError, EngineResult } from "./engine.ts";
export { BLOCKED_V4, BLOCKED_V6, BOX_BRIDGE_PREFIX, boxBridgeName, BUILD_BRIDGE, DEFAULT_BUILD_SUBNET, egressRules, egressRuleSet, METADATA_ADDRESS } from "./egress.ts";
export type { EgressInput, EgressRule } from "./egress.ts";
// The security review's box F3 and F7: the start check of the Engine's version and the host rules.
export { CHECK_PORT, egressCheckPlan, engineVersionHolds, MIN_ENGINE_VERSION } from "./egress-check.ts";
export type { CheckedNetwork, EgressCheck, EgressCheckProbe, EgressCheckResult, HostCheck } from "./egress-check.ts";
export { BRIDGE_DEADLINE_MISSED, initTooOld, listenForInit } from "./bridge/bridge-server.ts";
export { BRIDGE_FEATURES, bridgeFeatureSchema } from "./bridge/protocol.ts";
export type { BridgeFeature } from "./bridge/protocol.ts";
export type { Bridge, BridgedApp, BridgedBrowser, BridgedForward, BridgeListener, BridgeListenOptions } from "./bridge/bridge-server.ts";
export { bridgeProcesses } from "./bridge-processes.ts";
export { initEnvSchema, runInit } from "./init/init.ts";
export type { InitOptions } from "./init/init.ts";
// Milestone 3 (ticket 14): snapshots built and kept on the pool runner's Docker, and the services' health report.
export { SERVICES_HEALTHY_WITHIN_MS } from "./boxes.ts";
export type { BoxService } from "./boxes.ts";
export { awaitServicesFile, SERVICES_FILE, servicesFileSchema, servicesFileText, SIDECAR_SERVICES_FILE, writeServicesFile } from "./services-file.ts";
export { createDockerSnapshots, dockerCliBuilder, splitImageRef } from "./snapshot/snapshots.ts";
export type { DockerSnapshots, DockerSnapshotsOptions, SnapshotBuilder, SnapshotGit } from "./snapshot/snapshots.ts";
export { planSnapshotBuild, SETUP_FAILED_MARKER, snapshotTag } from "./snapshot/dockerfile.ts";
export { scanImageArchive } from "./snapshot/image-scan.ts";
