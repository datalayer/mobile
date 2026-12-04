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
 * An agent runtime with the deployment it was launched for (`''` for none),
 * whether it is kept always on and whether it is anonymous shared (one of the
 * runtimes signed-out visitors share, always on too), as the Operator answers
 * them (`deployment_uid`, `always_on`, `anonymous_shared`): attributes, never kinds.
 */
export type ListedRuntime = AgentRuntime & { deploymentUid: string; alwaysOn: boolean; anonymousShared: boolean };

/** What the list says of an anonymous shared runtime, beside *Always on*. */
export const ANONYMOUS_SHARED_LABEL = 'Anonymous shared';

/** A runtime's attributes as the list marks them: *Always on*, *Anonymous shared*, both, or nothing. */
export const marksOf = (runtime: Pick<ListedRuntime, 'alwaysOn' | 'anonymousShared'>, alwaysOnLabel: string): string | undefined =>
  [runtime.alwaysOn ? alwaysOnLabel : '', runtime.anonymousShared ? ANONYMOUS_SHARED_LABEL : ''].filter(Boolean).join(', ') || undefined;

/** The runtimes service's answer, agent runtimes only, each with its deployment and always on. */
export function listedRuntimesOf(body: Record<string, unknown>): ListedRuntime[] {
  const raw = new Map(
    records(body.runtimes).map(item => [text(item.runtime_name) || text(item.pod_name), item] as const)
  );
  return agentRuntimesOf(body).map(runtime => {
    const item = record(raw.get(runtime.runtimeName));
    return {
      ...runtime,
      deploymentUid: text(item.deployment_uid),
      alwaysOn: item.always_on === true,
      anonymousShared: item.anonymous_shared === true
    };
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
