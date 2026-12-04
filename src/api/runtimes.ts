/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

/**
 * A person's running agent runtimes, from the runtimes service, read by Agent
 * Runtimes' portable contract. Raw runtimes have no application
 * capabilities.
 */

import { agentRuntimesOf, type AgentRuntime } from '@datalayer/agent-runtimes/lib/portable';
import type { Client } from './client';
import type { Application } from './deployments';
import { record, records, text } from './fields';

/**
 * An agent runtime with the deployment it was launched for (`''` for none)
 * and whether it is kept always on, as the Operator answers them
 * (`deployment_uid`, `always_on`): an attribute, never a kind.
 */
export type ListedRuntime = AgentRuntime & { deploymentUid: string; alwaysOn: boolean };

/** The runtimes service's answer, agent runtimes only, each with its deployment and always on. */
export function listedRuntimesOf(body: Record<string, unknown>): ListedRuntime[] {
  const raw = new Map(
    records(body.runtimes).map(item => [text(item.runtime_name) || text(item.pod_name), item] as const)
  );
  return agentRuntimesOf(body).map(runtime => {
    const item = record(raw.get(runtime.runtimeName));
    return { ...runtime, deploymentUid: text(item.deployment_uid), alwaysOn: item.always_on === true };
  });
}

/** The person's agent runtimes: notebooks and terminals belong to the web workspace. */
export async function listAgentRuntimes(client: Client): Promise<ListedRuntime[]> {
  return listedRuntimesOf(await client('/api/runtimes/v1/runtimes'));
}

/**
 * One of the person's agents, however it was launched: shipped (an
 * application's deployments) or on a runtime of its own. Always on is an
 * attribute of either, never a kind.
 */
export type AgentItem =
  | { from: 'deployment'; key: string; application: Application }
  | { from: 'runtime'; key: string; runtime: ListedRuntime };

/**
 * The person's agents in one list: each application once, its deployments'
 * runtimes (the always-on one included) with it, then every other agent
 * runtime.
 */
export function agentsOf(applications: readonly Application[], runtimes: readonly ListedRuntime[]): AgentItem[] {
  const deployed = new Set(applications.flatMap(app => app.deployments.map(d => d.uid)));
  return [
    ...applications.map(application => ({ from: 'deployment' as const, key: `app-${application.appUid}`, application })),
    ...runtimes
      .filter(runtime => !runtime.deploymentUid || !deployed.has(runtime.deploymentUid))
      .map(runtime => ({ from: 'runtime' as const, key: `runtime-${runtime.runtimeName}`, runtime }))
  ];
}
