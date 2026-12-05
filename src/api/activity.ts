/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

/**
 * What an agent, or all of the person's, is doing, read from where each
 * fact is held (no service sums it up), as the Studio reads it:
 *
 * - its open and paused sessions, as ai-agents lists them from the Operator
 *   (`GET /api/ai-agents/v1/agents/sessions`): an open one is in progress, a
 *   paused one is completed; its tests' are left out;
 * - its ended sessions, the conversations ai-agents keeps (`…?state=ended`);
 * - its schedules, from the scheduler (`GET /api/scheduler/v1/schedules`),
 *   those whose target is one of its deployments. Their failure is said in
 *   `scheduledProblem`, never thrown, so the rest stands.
 *
 * Read by Agent Runtimes' portable `activityOf`, the shape every client draws.
 */

import { activityOf, type AppActivity } from '@datalayer/agent-runtimes/lib/portable';
import type { Client } from './client';
import { isoOf, type Raw, record, records, text } from './fields';

const SESSIONS = '/api/ai-agents/v1/agents/sessions';

/** A schedule as the scheduler lists it, in `activityOf`'s words, when it targets a deployment (of `agentspecUid`, when named). */
export function scheduledOf(raw: Raw, agentspecUid?: string): Raw | null {
  if (text(raw.target_kind_s) !== 'deployment') {
    return null;
  }
  let config: Raw = {};
  try {
    config = record(JSON.parse(text(raw.config_json_t) || '{}'));
  } catch {
    return null;
  }
  if (agentspecUid && text(config.agentspec_uid) !== agentspecUid) {
    return null;
  }
  return {
    deployment_uid: config.deployment_uid,
    agentspec_uid: config.agentspec_uid,
    version: config.version,
    position: config.position,
    cron: raw.cron_expression_s,
    description: config.description,
    next_at: raw.next_planned_ts_dt
  };
}

/** An open session as an in-progress entry: since its last activity. */
const inProgressOf = (session: Raw): Raw => ({
  uid: session.uid,
  agentspec_uid: session.agentspec_uid,
  session_uid: session.uid,
  deployment_uid: session.deployment_uid,
  kind: 'run',
  summary: session.title,
  created_at: isoOf(session.last_activity_at),
  purpose: session.purpose
});

/** A listed session in the record's row shape (`sessionRowOf`). */
const rowOf = (session: Raw): Raw => {
  const at = isoOf(session.last_activity_at) || isoOf(session.ended_at);
  return { ...session, last_activity_at: at, started_at: isoOf(session.started_at) || at };
};

const newestFirst = (a: Raw, b: Raw): number =>
  (isoOf(b.last_activity_at) || isoOf(b.ended_at)).localeCompare(isoOf(a.last_activity_at) || isoOf(a.ended_at));

/**
 * One agent's activity, or, with none, all of the caller's; completed
 * sessions a page at a time from `offset` (the ended ones are paged by
 * ai-agents; the live ones come with the first page).
 */
export async function readActivity(client: Client, appUid?: string, offset = 0, limit = 20): Promise<AppActivity> {
  const mine = (raw: Raw) => text(raw.purpose) !== 'test' && (!appUid || text(raw.agentspec_uid) === appUid);
  const [live, ended, schedules] = await Promise.all([
    offset === 0 ? client(`${SESSIONS}?limit=200`).then(body => records(body.sessions).filter(mine)) : Promise.resolve([] as Raw[]),
    client(`${SESSIONS}?state=ended&limit=${limit}&offset=${offset}`).then(body => records(body.sessions)),
    offset === 0
      ? client('/api/scheduler/v1/schedules').then(
          body => ({ runs: records(body.schedules).map(raw => scheduledOf(raw, appUid)).filter((run): run is Raw => run !== null), problem: '' }),
          (error: unknown) => ({ runs: [] as Raw[], problem: `Its schedules could not be read: ${error instanceof Error ? error.message : String(error)}` })
        )
      : Promise.resolve({ runs: [] as Raw[], problem: '' })
  ]);
  const open = live.filter(session => session.state === 'open').sort(newestFirst);
  const completed = [...live.filter(session => session.state === 'paused'), ...ended.filter(mine)].sort(newestFirst);
  return activityOf({
    in_progress: open.map(inProgressOf),
    scheduled: schedules.runs.sort((a, b) => (text(a.next_at) || '￿').localeCompare(text(b.next_at) || '￿')),
    scheduled_problem: schedules.problem,
    completed: completed.map(rowOf),
    next_offset: ended.length < limit ? null : offset + limit
  });
}
