/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

/**
 * A person's conversations: their open and paused sessions, as ai-agents
 * lists them from the Operator (`/agents/sessions`), and where each one can
 * be reached now (`/agents/conversations/mine/…/reach`).
 *
 * A thread names its deployment, never a runtime: where it is continued is
 * asked of ai-agents each time it is opened (`locateThread`) —
 * its deployment's always-on runtime, a runtime of the person's own, one to
 * start, or why not — whoever's the application, so an old runtime address is
 * never trusted. A new conversation is located the same way from its
 * deployment (`locateNew`), the person's own or one shared with them.
 */

import { agentRuntimesUrlOf, type AgentRuntime } from '@datalayer/agent-runtimes/lib/portable';
import type { Client } from './client';
import type { SessionAddress } from './deployments';
import { count, isoOf, type Raw, record, records, segment, text } from './fields';

/** One of the person's open or paused conversations with an agent. */
export type ConversationThread = {
  /** The session's ULID. */
  sessionUid: string;
  /** `<AGENT_ULID>:<SESSION_ULID>`. */
  address: string;
  appUid: string;
  deploymentUid: string;
  state: 'open' | 'paused';
  lastActivityAt: string;
  /** What the person, or the agent, called it. */
  title: string;
  turns: number;
};

export function threadOf(raw: Raw): ConversationThread {
  return {
    sessionUid: text(raw.uid),
    address: text(raw.address),
    appUid: text(raw.agentspec_uid),
    deploymentUid: text(raw.deployment_uid),
    state: raw.state === 'paused' ? 'paused' : 'open',
    lastActivityAt: isoOf(raw.last_activity_at),
    title: text(raw.title),
    turns: Math.max(0, Math.trunc(count(raw.turns)))
  };
}

/** A thread under its title (as the web lists it). */
export const threadTitle = (thread: ConversationThread): string => thread.title || 'A conversation with no words yet';

const SESSIONS = '/api/ai-agents/v1/agents/sessions';
const THREADS = '/api/ai-agents/v1/agents/conversations/mine/threads';
const NEW = '/api/ai-agents/v1/agents/conversations/mine/deployments';

/**
 * The person's open and paused sessions, most recently active first: with one
 * agent, or with every one, whoever's (ai-agents lists the caller's own when
 * neither `opened_by` nor `agentspec_uid` is named; one agent's are kept here).
 */
export async function listThreads(client: Client, appUid = ''): Promise<ConversationThread[]> {
  const body = await client(`${SESSIONS}?limit=50`);
  return records(body.sessions)
    .map(threadOf)
    .filter(thread => thread.sessionUid && (!appUid || thread.appUid === appUid));
}

/** What the thread's deployment is, as ai-agents names it with where it is continued. */
export type ThreadPlace = { appUid: string; appName: string; deploymentUid: string; version: number; owner: boolean };

/**
 * Where one of the person's conversations is continued now (ai-agents'
 * `…/threads/{uid}/reach`): on a runtime that answers now — its
 * deployment's always-on runtime, or one of their own — with a runtime of their own to
 * start first, or not, in ai-agents' sentence.
 */
export type ThreadReach =
  | ({ kind: 'reachable'; address: SessionAddress; on: 'always_on' | 'own' } & ThreadPlace)
  | ({ kind: 'launch' } & ThreadPlace)
  | { kind: 'closed'; why: string };

/** Said when ai-agents' answer cannot be read: nothing is sent anywhere. */
export const REACH_UNREAD = 'Where this conversation continues could not be read: open it on the web.';

/** Said before a runtime of the person's own is started for a conversation. */
/**
 * How long Start and continue waits: ai-agents answers once the computer is up and the
 * application's agent is created on it, which takes minutes, not the client's 20 s.
 */
export const LAUNCH_TIMEOUT_MS = 300_000;

export const STARTS_YOUR_RUNTIME =
  'Nothing runs this application for you now. Continuing starts a computer of your own for it, as its page on the web does, and its time is counted to your credits.';

const reachable = (url: unknown, agent: unknown): SessionAddress | null => {
  const baseUrl = text(url).replace(/\/+$/, '');
  const id = text(agent);
  return /^https:\/\//.test(baseUrl) && id ? { baseUrl, agent: id } : null;
};

/** ai-agents' answer, strictly: an unknown kind or an address that is not HTTPS is closed. */
export function threadReachOf(raw: Raw): ThreadReach {
  const place: ThreadPlace = {
    appUid: text(raw.agentspec_uid),
    appName: text(raw.agentspec_name),
    deploymentUid: text(raw.deployment_uid),
    version: Math.max(1, Math.trunc(count(raw.version))),
    owner: raw.owner === true
  };
  if (raw.reach === 'closed') {
    return { kind: 'closed', why: text(raw.reason) || REACH_UNREAD };
  }
  if (!place.appUid || !place.deploymentUid) {
    return { kind: 'closed', why: REACH_UNREAD };
  }
  if (raw.reach === 'launch') {
    return { kind: 'launch', ...place };
  }
  if (raw.reach === 'always_on' || raw.reach === 'runtime') {
    const address = reachable(raw.url, raw.agent_id);
    return address ? { kind: 'reachable', address, on: raw.reach === 'always_on' ? 'always_on' : 'own', ...place } : { kind: 'closed', why: REACH_UNREAD };
  }
  return { kind: 'closed', why: REACH_UNREAD };
}

/** Where a conversation continues now; asked each time it is opened, never remembered. */
export async function locateThread(client: Client, sessionUid: string): Promise<ThreadReach> {
  const body = await client(`${THREADS}/${segment(sessionUid)}/reach`);
  return threadReachOf(record(body.reach));
}

/**
 * Where a new conversation with a deployment is had now (decided 15 October
 * 2026): the person's own, or one shared with them, as a thread is located;
 * one they may not open is not found.
 */
export async function locateNew(client: Client, deploymentUid: string): Promise<ThreadReach> {
  const body = await client(`${NEW}/${segment(deploymentUid)}/reach`);
  return threadReachOf(record(body.reach));
}

/** Start a runtime of the person's own for a new conversation ai-agents said `launch` of. */
export async function startNewRuntime(client: Client, deploymentUid: string): Promise<ThreadReach> {
  const body = await client(`${NEW}/${segment(deploymentUid)}/reach`, { method: 'POST', timeoutMs: LAUNCH_TIMEOUT_MS });
  return threadReachOf(record(body.reach));
}

/** Start a runtime of the person's own for a conversation ai-agents said `launch` of; answers where it continues. */
export async function startThreadRuntime(client: Client, sessionUid: string): Promise<ThreadReach> {
  const body = await client(`${THREADS}/${segment(sessionUid)}/reach`, { method: 'POST', timeoutMs: LAUNCH_TIMEOUT_MS });
  return threadReachOf(record(body.reach));
}

/** An agent on a standalone runtime, as its `/api/v1/agents` lists it. */
export type RuntimeAgent = { id: string; name: string };

/**
 * The agents a standalone runtime serves over AG-UI, from its own list
 * (`GET {agent-runtimes}/api/v1/agents`). Refused, in a sentence, when it
 * answers none.
 */
export async function runtimeAgents(
  runtime: Pick<AgentRuntime, 'ingress' | 'runtimeName'>,
  token: string | undefined,
  fetcher: typeof fetch
): Promise<{ baseUrl: string; agents: RuntimeAgent[] }> {
  const baseUrl = agentRuntimesUrlOf(runtime.ingress);
  const response = await fetcher(`${baseUrl}/api/v1/agents`, {
    headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
  });
  if (!response.ok) {
    throw new Error(`${runtime.runtimeName} did not list its agents (${response.status}).`);
  }
  const body = (await response.json()) as { agents?: unknown };
  const agents = records(body.agents)
    .filter(agent => (text(agent.transport) || text(agent.protocol) || 'ag-ui') === 'ag-ui')
    .map(agent => ({ id: text(agent.id), name: text(agent.name) || text(agent.id) }))
    .filter(agent => agent.id);
  if (!agents.length) {
    throw new Error(`${runtime.runtimeName} has no agent to talk to over AG-UI.`);
  }
  return { baseUrl, agents };
}

/**
 * The ULID of the agent a session is had with on a runtime, under which its
 * sessions are addressed: its entry in the runtime's own list
 * (`GET {agent-runtimes}/api/v1/runtime-agents`) whose `id` is the agent
 * ai-agents named. Refused, in a sentence, when the runtime names none.
 */
export async function runtimeAgentUid(
  address: SessionAddress,
  token: string | undefined,
  fetcher: typeof fetch
): Promise<string> {
  const response = await fetcher(`${address.baseUrl}/api/v1/runtime-agents`, {
    headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
  });
  if (!response.ok) {
    throw new Error(`The runtime did not list its agents (${response.status}).`);
  }
  const body = (await response.json()) as { agents?: unknown };
  const found = records(body.agents).find(agent => text(agent.id) === address.agent && text(agent.agent_uid));
  if (!found) {
    throw new Error(`The runtime does not run ${address.agent} now: open the conversation again.`);
  }
  return text(found.agent_uid);
}
