/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

import {
  activityOf,
  entrySaid,
  mergeActivityPages,
  scheduledSays,
  sessionStateSaid
} from '@datalayer/agent-runtimes/lib/portable';
import { readActivity } from '../api/activity';
import { sessionDetail, UNTITLED_SESSION } from '../features/activity/ActivitySections';

const page = (body: Record<string, unknown>) => activityOf(body);

/** A completed row as ai-agents lists a session: the record's row, never an entry. */
const session = (uid: string, appUid = 'app-1', more: Record<string, unknown> = {}) => ({
  uid,
  agentspec_uid: appUid,
  deployment_uid: 'd-1',
  version: 3,
  purpose: '',
  launch_uid: '',
  owner_uid: 'o-1',
  opened_by: 'o-1',
  woken_by: '',
  state: 'paused',
  agent: 'inbox-triage',
  harness: '',
  title: '',
  archived: false,
  runs_on: null,
  lineage: { forked_from: null, imported_from: null },
  turns: 1,
  started_at: '2026-10-21T08:00:00Z',
  kept_until: '',
  ...more
});

/** What each place answers: the Operator's sessions, the ended ones ai-agents keeps, the scheduler's schedules. */
const places = (asked: string[], schedules: unknown = { schedules: [] }) =>
  (async (path: string) => {
    asked.push(path);
    if (path.startsWith('/api/scheduler/')) {
      if (schedules instanceof Error) throw schedules;
      return schedules;
    }
    if (path.includes('state=ended')) {
      return { sessions: [{ uid: 'e1', agentspec_uid: 'app-1', state: 'ended', agent: 'inbox-triage', title: 'The inbox, Thursday', ended_at: '2026-10-20T08:00:00Z' }] };
    }
    return { sessions: [
      { uid: 'o1', agentspec_uid: 'app-1', deployment_uid: 'd-1', state: 'open', title: 'Triage the inbox', last_activity_at: 1796458334 },
      { uid: 'p1', agentspec_uid: 'app-1', deployment_uid: 'd-1', state: 'paused', agent: 'inbox-triage', title: 'Paused one', last_activity_at: 1796458000 },
      { uid: 't1', agentspec_uid: 'app-1', state: 'open', purpose: 'test', last_activity_at: 1796458334 },
      { uid: 'x1', agentspec_uid: 'app-2', state: 'open', last_activity_at: 1796458334 }
    ] };
  }) as unknown as Parameters<typeof readActivity>[0];

describe('Activity read from where each fact is held', () => {
  it('says open sessions in progress, paused and ended ones completed, and its schedules, its tests left out', async () => {
    const asked: string[] = [];
    const schedule = {
      target_kind_s: 'deployment',
      config_json_t: JSON.stringify({ agentspec_uid: 'app-1', deployment_uid: 'd-1', version: 3, position: 0, description: 'Every weekday morning' }),
      cron_expression_s: '0 8 * * 1-5',
      next_planned_ts_dt: '2026-10-22T08:00:00Z'
    };
    const other = { ...schedule, config_json_t: JSON.stringify({ agentspec_uid: 'app-2' }) };
    const work = await readActivity(places(asked, { schedules: [schedule, other, { target_kind_s: 'notebook' }] }), 'app-1');
    expect(work.inProgress.map(entry => entrySaid(entry))).toEqual(['Triage the inbox']);
    expect(work.inProgress[0]!.createdAt).toBe(new Date(1796458334 * 1000).toISOString());
    expect(work.scheduled.map(scheduledSays)).toEqual(['Every weekday morning (0 8 * * 1-5) · version 3']);
    expect(work.completed.map(row => [row.title, sessionStateSaid(row), row.agent])).toEqual([
      ['Paused one', 'Paused', 'inbox-triage'],
      ['The inbox, Thursday', 'Ended', 'inbox-triage']
    ]);
    expect(work.nextOffset).toBeNull();
    expect(asked).toEqual([
      '/api/ai-agents/v1/agents/sessions?limit=200',
      '/api/ai-agents/v1/agents/sessions?state=ended&limit=20&offset=0',
      '/api/scheduler/v1/schedules'
    ]);
  });

  it('says why its schedules could not be read, and the rest stands', async () => {
    const work = await readActivity(places([], new Error('503')), 'app-1');
    expect(work.scheduledProblem).toBe('Its schedules could not be read: 503');
    expect(work.inProgress).toHaveLength(1);
  });

  it("asks only the ended sessions past the first page", async () => {
    const asked: string[] = [];
    const work = await readActivity(places(asked), undefined, 40);
    expect(asked).toEqual(['/api/ai-agents/v1/agents/sessions?state=ended&limit=20&offset=40']);
    expect(work.inProgress).toEqual([]);
    expect(work.completed.map(row => row.uid)).toEqual(['e1']);
  });
});

describe('the activity of every application', () => {
  it('names the application of each session and scheduled run', () => {
    const work = page({
      in_progress: [{ uid: 'r1', agentspec_uid: 'app-2', session_uid: 's1', kind: 'run' }],
      scheduled: [{ deployment_uid: 'd1', agentspec_uid: 'app-1', cron: '0 9 * * 1', next_at: '2026-10-12T09:00:00Z' }],
      completed: [session('s2', 'app-1')],
      next_offset: 20
    });
    expect(work.inProgress[0]!.agentspecUid).toBe('app-2');
    expect(work.scheduled[0]!.agentspecUid).toBe('app-1');
    expect(work.completed[0]!.agentspecUid).toBe('app-1');
    expect(work.completed[0]!.startedAt).toBe('2026-10-21T08:00:00Z');
    expect(work.nextOffset).toBe(20);
  });

  it('says a session’s state, its agent and where it comes from, as the Studio does', () => {
    const [cloned, imported, plain] = page({
      completed: [
        session('c1', 'app-1', {
          state: 'open',
          turn: 'running',
          agent: 'shield-mvp-codex',
          harness: 'codex',
          title: 'Before the refactor',
          lineage: { forked_from: { uid: 'e67a52b2', at_turn: 2 }, imported_from: null }
        }),
        session('i1', 'app-1', {
          state: 'ended',
          lineage: { forked_from: null, imported_from: { digest: 'sha256:1', exported_at: '2026-10-20', exported_by: 'o-2' } }
        }),
        session('p1')
      ]
    }).completed;
    expect([cloned!.title, sessionStateSaid(cloned!), sessionDetail(cloned!)]).toEqual([
      'Before the refactor',
      'Open · answering',
      'shield-mvp-codex (codex) · Cloned from e67a52b2 at turn 2'
    ]);
    expect([sessionStateSaid(imported!), sessionDetail(imported!)]).toEqual(['Ended', 'inbox-triage · Imported from a file exported 2026-10-20']);
    expect([plain!.title || UNTITLED_SESSION, sessionStateSaid(plain!), sessionDetail(plain!)]).toEqual(['A conversation', 'Paused', 'inbox-triage']);
  });

  it('refuses a row of the older shape in a sentence, never guessing a state', () => {
    // The row ai-agents listed before 0.0.82: an entry with `session_uid`, `kind` and `created_at`, no `state`.
    expect(() => page({ completed: [{ uid: 'o1', agentspec_uid: 'app-1', session_uid: 's2', kind: 'session', created_at: '2026-10-20T08:00:00Z' }] })).toThrow(
      'There is no session state "" (session o1): one of open, paused, ended.'
    );
    expect(() => page({ completed: [{ agentspec_uid: 'app-1', state: 'paused' }] })).toThrow('A session row names its uid; this one does not.');
  });

  it('has no next page when the server says none', () => {
    expect(page({ completed: [], next_offset: null }).nextOffset).toBeNull();
    expect(page({ completed: [] }).nextOffset).toBeNull();
  });

  it('merges pages: in progress and scheduled from the first, completed from all, once each', () => {
    const first = page({
      in_progress: [{ uid: 'r1', session_uid: 's1' }],
      scheduled: [{ deployment_uid: 'd1', cron: '0 9 * * 1' }],
      scheduled_problem: '',
      completed: [session('a'), session('b')],
      next_offset: 2
    });
    const second = page({ completed: [session('b'), session('c')], next_offset: null });
    const merged = mergeActivityPages([first, second]);
    expect(merged.inProgress.map(e => e.uid)).toEqual(['r1']);
    expect(merged.scheduled).toHaveLength(1);
    expect(merged.completed.map(e => e.uid)).toEqual(['a', 'b', 'c']);
    expect(merged.nextOffset).toBeNull();
  });
});
