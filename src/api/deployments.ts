/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

/** Deployed agents, from ai-agents (`/api/ai-agents/v1/agents/deployments`). */

import {
  deploymentEventOf,
  notDeletedOf,
  resetBody,
  resetCountsOf,
  stateChangeBody,
  stoppedWorkOf,
  type DeploymentEvent,
  type DeploymentState,
  type ResetCounts,
  type StoppedWork
} from '@datalayer/agent-runtimes/lib/portable';
import type { Client } from './client';
import { count, type Raw, record, records, segment, text } from './fields';
import { deploymentProtocolsOf, type DeploymentProtocols } from '../protocols/deployments';

export type DeploymentTarget = 'hosted' | 'embedded' | 'preview';
// Pause, resume, reset and a deployment's events: Agent Runtimes' portable lifecycle, as the Studio's.
export type { DeploymentEvent, DeploymentState, ResetCounts, StoppedWork };

export type Deployment = {
  uid: string;
  appUid: string;
  appName: string;
  version: number;
  target: DeploymentTarget;
  state: DeploymentState;
  slug: string;
  updatedAt: string;
  speaks: DeploymentProtocols | null;
  /** Kept always on: set on its Ship tab on the web, with a budget for a day. An attribute, never a kind. */
  alwaysOn: boolean;
  /** `public`, `link` or private (`''`): a public one has a default limit when its owner set none. */
  visibility: string;
  /** Its owner's limit, in credits a day; `0` for none. */
  spendLimit: number;
  /** What its day's spend is read from (`always_on_record`): never where it runs. */
  alwaysOnRun: AlwaysOnRun;
};

/**
 * What an always-on deployment's spend today is read from, as ai-agents keeps
 * it (`always_on_record`): the day its runtimes last ran in and the one
 * running now. Its address is not read: only ai-agents locates a conversation.
 */
export type AlwaysOnRun = {
  state: string;
  /** The day (UTC, `2026-10-06`) `spentDay` is of. */
  day: string;
  spentDay: number;
  /** Seconds since the epoch; `0` when none was launched. */
  launchedAt: number;
  /** Credits a second. */
  burningRate: number;
  /** Credits it was reserved. */
  reserved: number;
};

/** An always-on agent's budget, as the web's My Agents says it: spent today (UTC) and its limit for a day, in credits. */
export type AlwaysOnBudget = { spent: number; limit: number };

/** The limit of a deployment anybody may open whose owner set none, in credits a day, as ai-agents applies it. */
export const DEFAULT_PUBLIC_LIMIT = 50;

const DAY_SECONDS = 86400;

const alwaysOnRunOf = (raw: Raw): AlwaysOnRun => ({
  state: text(raw.state),
  day: text(raw.day),
  spentDay: count(raw.spent_day),
  launchedAt: count(raw.launched_at),
  burningRate: count(raw.burning_rate),
  reserved: count(raw.reserved)
});

/** The limit that applies, in credits a day: its owner's, else the default of a public one, else none (`0`). */
export function limitOf(deployment: Pick<Deployment, 'target' | 'visibility' | 'spendLimit'>): number {
  if (deployment.spendLimit > 0) return deployment.spendLimit;
  const isPublic = deployment.target === 'embedded' || deployment.visibility === 'public' || deployment.visibility === 'link';
  return isPublic ? DEFAULT_PUBLIC_LIMIT : 0;
}

/** What its always-on runtimes spent today (UTC), the one running now included, as the web reads it. */
export function spentTodayOf(run: AlwaysOnRun, nowSeconds: number): number {
  const today = new Date(nowSeconds * 1000).toISOString().slice(0, 10);
  const before = run.day === today ? run.spentDay : 0;
  if (!['starting', 'running'].includes(run.state) || run.launchedAt <= 0 || run.burningRate <= 0) {
    return before;
  }
  const until = Math.min(nowSeconds, run.launchedAt + run.reserved / run.burningRate);
  const since = Math.floor(nowSeconds / DAY_SECONDS) * DAY_SECONDS;
  return before + Math.max(0, until - Math.max(run.launchedAt, since)) * run.burningRate;
}

export const alwaysOnBudgetOf = (deployment: Deployment, nowSeconds: number = Date.now() / 1000): AlwaysOnBudget => ({
  spent: spentTodayOf(deployment.alwaysOnRun, nowSeconds),
  limit: limitOf(deployment)
});

const creditsSays = (credits: number): string => {
  const amount = Math.max(0, credits);
  if (amount === 0) return '0.00';
  return amount < 0.01 ? amount.toFixed(4) : amount.toFixed(2);
};

/** An always-on agent's mark and its budget in words, as the web's My Agents says them. */
export const ALWAYS_ON_WORDS = {
  label: 'Always on',
  budget: ({ spent, limit }: AlwaysOnBudget): string =>
    limit > 0 ? `${creditsSays(spent)} of ${creditsSays(limit)} credits today` : `${creditsSays(spent)} credits today, no limit`
} as const;

/**
 * A runtime and the agent a conversation is had with there — always as
 * ai-agents locates it on opening (`locateThread`, `locateNew`), never read
 * from a deployment and remembered.
 */
export type SessionAddress = { baseUrl: string; agent: string };

/** The same reading as the web `deploymentOf`, limited to what mobile shows. */
export function deploymentOf(raw: Raw): Deployment {
  const version = count(raw.version);
  return {
    uid: text(raw.uid),
    appUid: text(raw.agentspec_uid),
    appName: text(raw.agentspec_name),
    version: version > 0 ? Math.trunc(version) : 1,
    target: raw.target === 'embedded' || raw.target === 'preview' ? raw.target : 'hosted',
    state: raw.state === 'paused' ? 'paused' : 'live',
    slug: text(raw.slug),
    updatedAt: text(raw.updated_at),
    speaks: deploymentProtocolsOf(raw.speaks),
    alwaysOn: raw.always_on === true,
    visibility: text(raw.visibility),
    spendLimit: Math.max(0, count(raw.spend_limit)),
    alwaysOnRun: alwaysOnRunOf(record(raw.always_on_record))
  };
}

/** One application and its deployments, newest first. */
export type Application = {
  appUid: string;
  name: string;
  deployments: Deployment[];
  /** Live when any of its deployments is. */
  state: DeploymentState;
  /** Its deployment kept always on, a live one first; `null` when none is. */
  alwaysOn: Deployment | null;
};

/** Deployments grouped under their application, previews left out, most recently changed first. */
export function applicationsOf(deployments: readonly Deployment[]): Application[] {
  const byApp = new Map<string, Application>();
  for (const deployment of deployments) {
    if (deployment.target === 'preview' || !deployment.appUid) {
      continue;
    }
    const known = byApp.get(deployment.appUid);
    if (known) {
      known.deployments.push(deployment);
      if (deployment.state === 'live') {
        known.state = 'live';
      }
      if (!known.name && deployment.appName) {
        known.name = deployment.appName;
      }
    } else {
      byApp.set(deployment.appUid, {
        appUid: deployment.appUid,
        name: deployment.appName,
        deployments: [deployment],
        state: deployment.state,
        alwaysOn: null
      });
    }
  }
  for (const app of byApp.values()) {
    app.alwaysOn =
      app.deployments.filter(d => d.alwaysOn).sort((a, b) => (a.state === 'live' ? 0 : 1) - (b.state === 'live' ? 0 : 1))[0] ?? null;
  }
  const latest = (app: Application) =>
    app.deployments.reduce((max, d) => (d.updatedAt > max ? d.updatedAt : max), '');
  return [...byApp.values()].sort((a, b) => latest(b).localeCompare(latest(a)));
}

const BASE = '/api/ai-agents/v1/agents/deployments';

export async function listDeployments(client: Client): Promise<Deployment[]> {
  const body = await client(BASE);
  return records(body.deployments).map(deploymentOf);
}

/**
 * One application's deployments with the identity each acts under checked now
 * by the server (`identity=true`): Application → Protocols.
 */
export async function listCheckedDeployments(client: Client, appUid: string): Promise<Deployment[]> {
  const body = await client(`${BASE}?agentspec_uid=${segment(appUid)}&identity=true`);
  return records(body.deployments).map(deploymentOf);
}

export async function getDeployment(client: Client, uid: string): Promise<Deployment> {
  const body = await client(`${BASE}/${segment(uid)}`);
  return deploymentOf(record(body.deployment ?? body));
}

/** Owner-only on the server: pause/resume one exact deployment version. */
export async function changeDeploymentState(
  client: Client,
  deployment: Pick<Deployment, 'uid' | 'version'>,
  state: DeploymentState
): Promise<{ deployment: Deployment; work: StoppedWork | null }> {
  const body = await client(`${BASE}/${segment(deployment.uid)}`, {
    method: 'PATCH', body: stateChangeBody(deployment.version, state)
  });
  return {
    deployment: deploymentOf(record(body.deployment)),
    work: body.work ? stoppedWorkOf(record(body.work)) : null
  };
}

export async function getResetCounts(client: Client, uid: string): Promise<{ paused: boolean; counts: ResetCounts }> {
  const body = await client(`${BASE}/${segment(uid)}/reset`);
  return { paused: body.paused === true, counts: resetCountsOf(record(body.reset)) };
}

export async function resetDeployment(
  client: Client,
  uid: string,
  confirmed: Pick<ResetCounts, 'conversations' | 'schedules'>
): Promise<{ notDeleted: { what: string; why: string }[] }> {
  const body = await client(`${BASE}/${segment(uid)}/reset`, {
    method: 'POST',
    body: resetBody(confirmed)
  });
  return { notDeleted: notDeletedOf(body) };
}

export async function listDeploymentEvents(client: Client, uid: string): Promise<DeploymentEvent[]> {
  const body = await client(`${BASE}/${segment(uid)}/events?limit=20`);
  return records(body.events).map(deploymentEventOf);
}

/** A deployment shared with the person (invited, not theirs), as ai-agents lists it. */
export type SharedDeployment = {
  uid: string;
  appUid: string;
  appName: string;
  state: 'live' | 'paused' | 'gone';
  /** Why nothing is sent to it now; `''` while live. */
  says: string;
  ownerName: string;
};

const sharedOf = (raw: Raw, gone: boolean): SharedDeployment | null => {
  const uid = text(raw.uid);
  if (!uid) return null;
  const owner = record(raw.owner);
  const state = gone ? 'gone' : raw.state === 'live' ? 'live' : 'paused';
  return {
    uid,
    appUid: text(raw.agentspec_uid),
    appName: text(raw.agentspec_name),
    state,
    // A state the phone cannot read is not live: nothing is offered for it.
    says: text(raw.says) || (state === 'live' ? '' : 'Nothing is sent to it now.'),
    ownerName: text(owner.name) || (text(owner.handle) ? `@${text(owner.handle)}` : '')
  };
};

/**
 * The deployments shared with the person (ai-agents `/agents/deployments/shared`,
 * decided 15 October 2026): those that invite them now, live or paused, and
 * those they talked to that were taken down since.
 */
export async function listShared(client: Client): Promise<SharedDeployment[]> {
  const body = await client(`${BASE}/shared`);
  return [
    ...records(body.shared).map(raw => sharedOf(raw, false)),
    ...records(body.gone).map(raw => sharedOf(raw, true))
  ].filter((item): item is SharedDeployment => item !== null);
}
