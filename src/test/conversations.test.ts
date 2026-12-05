/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

/**
 * Conversations on the phone, over Agent Runtimes'
 * portable session clients and conversation reducer: threads and where they
 * are reached, prompt/stream/stop/resume, questions, the safe Markdown subset,
 * and what survives navigation and the background.
 */

import { RUN_CUT_SHORT, RuntimeRefusal, type AgUiEvent, type AgentSessionsClient, type AgentRunClient, type RunMeasure, type StreamOptions } from '@datalayer/agent-runtimes/lib/portable';
import {
  LAUNCH_TIMEOUT_MS, listThreads, locateNew, locateThread, REACH_UNREAD, runtimeAgents, runtimeAgentUid, startNewRuntime, startThreadRuntime, threadOf, threadReachOf, threadTitle
} from '../api/conversations';
import { deploymentOf, listShared } from '../api/deployments';
import { flushRunMetrics, runMetrics, setMetricsSink } from '../telemetry/runMetrics';
import { ConversationController, FILE_ON_THE_WEB, ONE_TURN_AT_A_TIME } from '../features/conversations/controller';
import { blocksOf, linkAllowed, spansOf } from '../features/conversations/markdownBlocks';
import { conversationFor, forgetConversations, HELD_LIMIT, heldCount, holdAs } from '../features/conversations/registry';

const ALWAYS_ON = {
  uid: 'd1', agentspec_uid: 'a1', agentspec_name: 'Desk', version: 3, target: 'hosted', state: 'live', always_on: true,
  always_on_record: { state: 'running', url: 'https://run1.datalayer.run/agent-runtimes/rt-9/', agent_id: 'desk-agent' }
};

describe('threads and where they are reached', () => {
  it('lists a session as ai-agents lists it from the Operator, its moment in seconds read as ISO', () => {
    const thread = threadOf({
      uid: 'S1', address: 'A1:S1', agent_uid: 'A1', state: 'paused', agentspec_uid: 'a1', deployment_uid: 'd1',
      last_activity_at: 1796458334, title: '', turns: 2
    });
    expect(thread).toEqual({
      sessionUid: 'S1', address: 'A1:S1', appUid: 'a1', deploymentUid: 'd1', state: 'paused',
      lastActivityAt: new Date(1796458334 * 1000).toISOString(), title: '', turns: 2
    });
    expect(threadTitle(thread)).toBe('A conversation with no words yet');
    expect(threadTitle({ ...thread, title: 'Order 7' })).toBe('Order 7');
  });

  it("lists the person's own sessions, one agent's kept here", async () => {
    const asked: string[] = [];
    const client = (async (path: string) => {
      asked.push(path);
      return { sessions: [
        { uid: 'S1', agentspec_uid: 'a1', deployment_uid: 'd1', state: 'open' },
        { uid: 'S2', agentspec_uid: 'a2', deployment_uid: 'd2', state: 'open' },
        { agentspec_uid: 'a1' }
      ] };
    }) as never;
    expect((await listThreads(client, 'a1')).map(thread => thread.sessionUid)).toEqual(['S1']);
    expect((await listThreads(client)).map(thread => thread.sessionUid)).toEqual(['S1', 'S2']);
    expect(asked).toEqual(['/api/ai-agents/v1/agents/sessions?limit=50', '/api/ai-agents/v1/agents/sessions?limit=50']);
  });

  it("reads the agent's ULID from its runtime's list, by the agent ai-agents named", async () => {
    const fetcher = jest.fn(async () => new Response(JSON.stringify({ agents: [
      { id: 'default', agent_uid: '', agent_spec_id: 'desk' },
      { id: 'desk', agent_uid: '01M92M48DPNNGZZ856JMS68X80', agent_spec_id: 'desk' }
    ] })));
    const address = { baseUrl: 'https://run1/agent-runtimes/rt-2', agent: 'desk' };
    expect(await runtimeAgentUid(address, 'tok', fetcher as never)).toBe('01M92M48DPNNGZZ856JMS68X80');
    expect((fetcher.mock.calls[0] as unknown[])[0]).toBe('https://run1/agent-runtimes/rt-2/api/v1/runtime-agents');
    await expect(runtimeAgentUid({ ...address, agent: 'default' }, 'tok', fetcher as never)).rejects.toThrow(/does not run default/);
    const refused = jest.fn(async () => new Response('{}', { status: 503 }));
    await expect(runtimeAgentUid(address, 'tok', refused as never)).rejects.toThrow(/503/);
  });

  it('never reads a conversation address from a deployment: only ai-agents locates it', () => {
    const deployment = deploymentOf(ALWAYS_ON) as Record<string, unknown>;
    expect(deployment.sessionAddress).toBeUndefined();
    expect(JSON.stringify(deployment)).not.toContain('rt-9');
  });

  it('starts a new conversation with a deployment where ai-agents says, after the person asks (decided 15 October 2026)', async () => {
    const asked: { path: string; method?: string }[] = [];
    const client = (async (path: string, options?: { method?: string }) => {
      asked.push({ path, method: options?.method });
      return {
        reach: {
          session_uid: '', agentspec_uid: 'a1', agentspec_name: 'Desk', deployment_uid: 'd 1', version: 3, owner: false,
          reach: options?.method === 'POST' ? 'runtime' : 'launch', url: 'https://run1/agent-runtimes/rt-2', agent_id: 'desk'
        }
      };
    }) as never;
    expect(await locateNew(client, 'd 1')).toMatchObject({ kind: 'launch', deploymentUid: 'd 1', owner: false });
    expect(await startNewRuntime(client, 'd 1')).toMatchObject({ kind: 'reachable', on: 'own', address: { agent: 'desk' } });
    expect(asked).toEqual([
      { path: '/api/ai-agents/v1/agents/conversations/mine/deployments/d%201/reach', method: undefined },
      { path: '/api/ai-agents/v1/agents/conversations/mine/deployments/d%201/reach', method: 'POST' }
    ]);
  });

  it('waits minutes for Start and continue, as ai-agents answers once the computer and its agent are up', async () => {
    const limits: (number | undefined)[] = [];
    const client = (async (_path: string, options?: { timeoutMs?: number }) => {
      limits.push(options?.timeoutMs);
      return { reach: { session_uid: 's1', agentspec_uid: 'a1', agentspec_name: 'Desk', deployment_uid: 'd1', version: 1, owner: true, reach: 'runtime', url: 'https://run1/agent-runtimes/rt-2', agent_id: 'desk' } };
    }) as never;
    await startNewRuntime(client, 'd1');
    await startThreadRuntime(client, 's1');
    await locateNew(client, 'd1');
    expect(limits).toEqual([LAUNCH_TIMEOUT_MS, LAUNCH_TIMEOUT_MS, undefined]);
    expect(LAUNCH_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
  });

  it('continues a thread where ai-agents says it continues now, whoever the application is', async () => {
    const place = { session_uid: 's1', agentspec_uid: 'a1', agentspec_name: 'Desk', deployment_uid: 'd1', version: 4, owner: false };
    expect(threadReachOf({ ...place, reach: 'always_on', url: 'https://run1.datalayer.run/agent-runtimes/rt-9/', agent_id: 'desk' })).toEqual({
      kind: 'reachable', on: 'always_on', address: { baseUrl: 'https://run1.datalayer.run/agent-runtimes/rt-9', agent: 'desk' },
      appUid: 'a1', appName: 'Desk', deploymentUid: 'd1', version: 4, owner: false
    });
    expect(threadReachOf({ ...place, reach: 'runtime', url: 'https://run1/agent-runtimes/rt-2', agent_id: 'desk' })).toMatchObject({ kind: 'reachable', on: 'own' });
    expect(threadReachOf({ ...place, reach: 'launch' })).toMatchObject({ kind: 'launch', deploymentUid: 'd1', owner: false });
    expect(threadReachOf({ ...place, reach: 'closed', reason: 'Desk is paused by its owner, so this conversation is not continued now.' })).toEqual({
      kind: 'closed', why: 'Desk is paused by its owner, so this conversation is not continued now.'
    });
    // Fail closed: no address, not HTTPS, no agent, an unknown kind, no deployment.
    for (const raw of [
      { ...place, reach: 'always_on' },
      { ...place, reach: 'kept', url: 'https://run1/agent-runtimes/rt-2', agent_id: 'desk' },
      { ...place, reach: 'runtime', url: 'http://run1/agent-runtimes/rt-2', agent_id: 'desk' },
      { ...place, reach: 'runtime', url: 'javascript:alert(1)', agent_id: 'desk' },
      { ...place, reach: 'always_on', url: 'https://run1/agent-runtimes/rt-2' },
      { ...place, reach: 'somewhere', url: 'https://run1/agent-runtimes/rt-2', agent_id: 'desk' },
      { ...place, deployment_uid: '', reach: 'launch' },
      { reach: 'closed' }
    ]) {
      expect(threadReachOf(raw)).toEqual({ kind: 'closed', why: REACH_UNREAD });
    }
    const asked: { path: string; method?: string }[] = [];
    const client = (async (path: string, options?: { method?: string }) => {
      asked.push({ path, method: options?.method });
      return { reach: { ...place, reach: options?.method === 'POST' ? 'runtime' : 'launch', url: 'https://run1/agent-runtimes/rt-2', agent_id: 'desk' } };
    }) as never;
    expect(await locateThread(client, 's 1')).toMatchObject({ kind: 'launch' });
    expect(await startThreadRuntime(client, 's 1')).toMatchObject({ kind: 'reachable', on: 'own' });
    expect(asked).toEqual([
      { path: '/api/ai-agents/v1/agents/conversations/mine/threads/s%201/reach', method: undefined },
      { path: '/api/ai-agents/v1/agents/conversations/mine/threads/s%201/reach', method: 'POST' }
    ]);
  });

  it('finds a standalone runtime agents from its ingress, AG-UI only', async () => {
    const fetcher = jest.fn(async () => new Response(JSON.stringify({ agents: [
      { id: 'helper', name: 'Helper', transport: 'ag-ui' },
      { id: 'other', transport: 'a2a' }
    ] })));
    const found = await runtimeAgents({ ingress: 'https://h/jupyter/server/rt-1', runtimeName: 'rt-1' }, 'tok', fetcher as never);
    expect(found).toEqual({ baseUrl: 'https://h/agent-runtimes/rt-1', agents: [{ id: 'helper', name: 'Helper' }] });
    expect((fetcher.mock.calls[0] as unknown[])[0]).toBe('https://h/agent-runtimes/rt-1/api/v1/agents');
    const none = jest.fn(async () => new Response(JSON.stringify({ agents: [] })));
    await expect(runtimeAgents({ ingress: 'https://h/jupyter/server/rt-1', runtimeName: 'rt-1' }, 'tok', none as never)).rejects.toThrow(/no agent/);
    await expect(runtimeAgents({ ingress: '', runtimeName: 'rt-1' }, 'tok', none as never)).rejects.toThrow(/no address/);
  });
});

describe('the safe Markdown subset', () => {
  it('draws blocks and inline marks, and keeps raw HTML as words', () => {
    expect(blocksOf('# Title\n\nSome **bold** and `code`.\n\n- one\n- two\n\n```\n<script>x</script>\n```\n<img src=x onerror=alert(1)>')).toEqual([
      { kind: 'heading', level: 1, spans: [{ kind: 'text', text: 'Title' }] },
      { kind: 'paragraph', spans: [{ kind: 'text', text: 'Some ' }, { kind: 'strong', text: 'bold' }, { kind: 'text', text: ' and ' }, { kind: 'code', text: 'code' }, { kind: 'text', text: '.' }] },
      { kind: 'list', ordered: false, items: [[{ kind: 'text', text: 'one' }], [{ kind: 'text', text: 'two' }]] },
      { kind: 'code', text: '<script>x</script>' },
      { kind: 'paragraph', spans: [{ kind: 'text', text: '<img src=x onerror=alert(1)>' }] }
    ]);
  });

  it('keeps a link only for HTTPS or mail; anything else stays words', () => {
    expect(spansOf('[docs](https://datalayer.ai/docs)')).toEqual([{ kind: 'link', text: 'docs', url: 'https://datalayer.ai/docs' }]);
    expect(spansOf('[x](javascript:alert(1))')).toEqual([{ kind: 'text', text: '[x](javascript:alert(1))' }]);
    expect(linkAllowed('http://example.com')).toBe(false);
    expect(linkAllowed('mailto:ada@example.com')).toBe(true);
    expect(linkAllowed('datalayer://approvals/1')).toBe(false);
  });
});

/** A session's turn: framed, its words streamed. */
const turn = (...middle: AgUiEvent[]): AgUiEvent[] => [{ type: 'RUN_STARTED' }, ...middle, { type: 'RUN_FINISHED' }];
const words = (id: string, text: string): AgUiEvent[] => [
  { type: 'TEXT_MESSAGE_START', messageId: id, role: 'assistant' },
  { type: 'TEXT_MESSAGE_CONTENT', messageId: id, delta: text },
  { type: 'TEXT_MESSAGE_END', messageId: id }
];

type Played = AgUiEvent[] | ((options: StreamOptions) => Promise<void>);

/** A Session API that plays the turns it is given, in order, and records each call. */
function fakeSessions(plays: Played[], described: Record<string, unknown> | 'gone' = { uid: 's1', state: 'open', asking: null }) {
  const calls: unknown[][] = [];
  const play = async (options: StreamOptions) => {
    const next = plays.shift();
    if (!next) throw new Error('nothing more to play');
    if (typeof next === 'function') return next(options);
    for (const event of next) options.onEvent(event);
  };
  // What a conversation calls, and nothing else of the client: a call to anything more fails as undefined.
  const sessions = {
    start: async (start, options) => { calls.push(['start', start]); return play(options); },
    message: async (uid, text, options) => { calls.push(['message', uid, text]); return play(options); },
    changeSettings: async (uid, values, options) => { calls.push(['settings', uid, values]); return play(options); },
    resume: async (uid, options) => { calls.push(['resume', uid]); return play(options); },
    stop: async uid => { calls.push(['stop', uid]); return { uid, state: 'paused' }; },
    remove: async uid => {
      calls.push(['end', uid]);
      return { address: `A1:${uid}`, agent_uid: 'A1', session_uid: uid, details: {}, revision: '', messages: [], usage: {} };
    },
    describe: async uid => {
      calls.push(['describe', uid]);
      if (described === 'gone') throw new RuntimeRefusal(404, 'Session not held.');
      return described;
    },
    messages: async uid => {
      calls.push(['messages', uid]);
      return [{ id: 'u0', role: 'user', content: 'Earlier', createdAt: new Date() }, { id: 'a0', role: 'assistant', content: 'Answered earlier', createdAt: new Date() }];
    }
  } as Partial<AgentSessionsClient> as AgentSessionsClient;
  return { sessions, calls };
}

let ids = 0;
const newId = () => `id-${(ids += 1)}`;
/** Once what is already queued has run: a turn reads its agent's ULID before it is sent. */
const settled = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const appTarget = (sessions: AgentSessionsClient) => ({ kind: 'app' as const, sessions: async () => sessions, deploymentUid: 'd1', agentspecUid: 'a1', version: 3 });
const texts = (controller: ConversationController) =>
  controller.getView().conversation.items.map(item => ('text' in item ? `${item.kind}:${item.text}` : item.kind === 'end' ? `end:${item.end}` : item.kind));

describe('prompt, stream, stop and resume', () => {
  beforeEach(() => { ids = 0; });

  it('starts a new conversation with the first message on the deployment’s always-on runtime', async () => {
    // The runtime mints the session's uid, a ULID, and names it first.
    const minted = '01KA1B2C3D4E5F6G7H8J9K0M1N';
    const { sessions, calls } = fakeSessions([turn({ type: 'CUSTOM', name: 'agent.session', value: { address: `01KA0000000000000000000000:${minted}`, agent_uid: '01KA0000000000000000000000', session_uid: minted, state: 'open' } }, ...words('a1', 'Hello Ada'))]);
    const controller = new ConversationController(appTarget(sessions), null, newId);
    expect(await controller.send('  Hi  ')).toBe(true);
    expect(calls).toEqual([['start', { deploymentUid: 'd1', agentspecUid: 'a1', version: 3, opener: 'Hi' }]]);
    expect(texts(controller)).toEqual(['message:Hi', 'message:Hello Ada']);
    expect(controller.getView().uid).toBe(minted);
    expect(controller.running).toBe(false);
  });

  it('refuses a second message while a turn streams, and sends once', async () => {
    let release: () => void = () => {};
    const { sessions, calls } = fakeSessions([
      options => new Promise<void>(resolve => {
        options.onEvent({ type: 'RUN_STARTED' });
        release = () => { options.onEvent({ type: 'RUN_FINISHED' }); resolve(); };
      })
    ]);
    const controller = new ConversationController(appTarget(sessions), 's1', newId);
    const first = controller.send('One');
    expect(controller.running).toBe(true);
    expect(await controller.send('Two')).toBe(false);
    expect(texts(controller)).toContain(`error:${ONE_TURN_AT_A_TIME}`);
    await settled();
    release();
    await first;
    expect(calls.filter(call => call[0] === 'message')).toEqual([['message', 's1', 'One']]);
  });

  it('ends the turn at RUN_FINISHED though its stream is not seen to close, and cuts that stream only when let go', async () => {
    let lingering: AbortSignal | undefined;
    const measured: RunMeasure[] = [];
    const { sessions } = fakeSessions([
      options => new Promise<void>(() => {
        lingering = options.signal;
        for (const event of turn(...words('a', 'Hello'))) options.onEvent(event);
      }),
      turn(...words('b', 'Again'))
    ]);
    const controller = new ConversationController(appTarget(sessions), 's1', newId, { turn: m => measured.push(m), recovered: () => undefined });
    void controller.send('Hi');
    await settled();
    expect(controller.running).toBe(false);
    expect(measured).toHaveLength(1);
    expect(lingering?.aborted).toBe(false);
    expect(await controller.send('More')).toBe(true);
    expect(texts(controller).slice(-1)).toEqual(['message:Again']);
    controller.dispose();
    expect(lingering?.aborted).toBe(true);
  });

  it('stops the turn: the stream is cancelled here and on the runtime, and the conversation stays open', async () => {
    let aborted = false;
    const { sessions, calls } = fakeSessions([
      options => new Promise<void>((_, reject) => {
        options.onEvent({ type: 'RUN_STARTED' });
        options.onEvent({ type: 'TEXT_MESSAGE_START', messageId: 'a', role: 'assistant' });
        options.signal?.addEventListener('abort', () => {
          aborted = true;
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
      turn(...words('b', 'Next answer'))
    ]);
    const controller = new ConversationController(appTarget(sessions), 's1', newId);
    const sending = controller.send('Long job');
    await settled();
    await controller.stop();
    await sending;
    expect(aborted).toBe(true);
    expect(calls).toContainEqual(['stop', 's1']);
    expect(controller.running).toBe(false);
    expect(texts(controller).slice(-1)).toEqual(['end:stopped']);
    // Still open: the next message goes on in the same session.
    expect(await controller.send('Again')).toBe(true);
    expect(texts(controller).slice(-1)).toEqual(['message:Next answer']);
  });

  it('opens a held conversation by reading it; resumes only a paused one or one no longer held', async () => {
    const open = fakeSessions([], { uid: 's1', state: 'open', asking: null });
    const held = new ConversationController(appTarget(open.sessions), 's1', newId);
    await held.open();
    expect(open.calls.map(call => call[0])).toEqual(['describe', 'messages']);
    expect(texts(held)).toEqual(['message:Earlier', 'message:Answered earlier']);

    const stopped = fakeSessions([turn({ type: 'MESSAGES_SNAPSHOT', messages: [{ id: 'u', role: 'user', content: 'Before' }] })], { uid: 's1', state: 'paused' });
    const reopened = new ConversationController(appTarget(stopped.sessions), 's1', newId);
    await reopened.open();
    expect(stopped.calls).toEqual([['describe', 's1'], ['resume', 's1']]);
    expect(texts(reopened)).toEqual(['message:Before']);

    const gone = fakeSessions([turn({ type: 'MESSAGES_SNAPSHOT', messages: [{ id: 'u', role: 'user', content: 'From the record' }] })], 'gone');
    const fromRecord = new ConversationController(appTarget(gone.sessions), 's1', newId);
    await fromRecord.open();
    expect(gone.calls.map(call => call[0])).toEqual(['describe', 'resume']);
    expect(texts(fromRecord)).toEqual(['message:From the record']);
  });

  it('says a wordless turn by how it ended, and a refusal in the runtime sentence', async () => {
    const { sessions } = fakeSessions([
      turn(),
      async () => { throw new RuntimeRefusal(409, 'Desk is waiting for an answer: Which plan?'); }
    ]);
    const controller = new ConversationController(appTarget(sessions), 's1', newId);
    await controller.send('Do it');
    expect(texts(controller).slice(-1)).toEqual(['end:answered']);
    await controller.send('Again');
    expect(texts(controller).slice(-1)).toEqual(['error:Desk is waiting for an answer: Which plan?']);
  });

  it('talks to a standalone agent with the conversation so far, and terminates its run on Stop', async () => {
    const calls: unknown[][] = [];
    const runs: AgentRunClient = {
      run: async (thread, run, messages, options) => {
        calls.push(['run', thread, messages.map(message => `${message.role}:${message.content}`)]);
        if (messages.length > 4) {
          // The third run streams until it is stopped.
          options.onEvent({ type: 'RUN_STARTED' });
          return new Promise<void>((_, reject) =>
            options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
          );
        }
        for (const event of turn(...words(`a${calls.length}`, `Answer ${calls.length}`))) options.onEvent(event);
      },
      terminate: async thread => { calls.push(['terminate', thread]); }
    };
    const controller = new ConversationController({ kind: 'agent', runs }, null, newId);
    await controller.send('First');
    await controller.send('Second');
    expect(calls[1]).toEqual(['run', 'id-2', ['user:First', 'assistant:Answer 1', 'user:Second']]);
    // Nothing runs: Stop sends nothing.
    expect(await controller.stop()).toBe(0);
    const third = controller.send('Third');
    await controller.stop();
    await third;
    expect(calls.slice(-1)).toEqual([['terminate', 'id-2']]);
    expect(texts(controller).slice(-1)).toEqual(['end:stopped']);
    // A raw agent has no session to end.
    await controller.end();
    expect(controller.getView().ended).toBe(false);
  });
});

describe('questions the application asks', () => {
  beforeEach(() => { ids = 0; });
  const asked = (asking: Record<string, unknown>) =>
    [{ type: 'RUN_STARTED' }, ...words('q', String(asking.prompt)), { type: 'RUN_FINISHED', result: { asking } }] as AgUiEvent[];

  it('answers a choice and words with a message', async () => {
    const { sessions, calls } = fakeSessions([asked({ kind: 'choice', prompt: 'Which plan?', options: ['Free', 'Pro'] }), turn(...words('a', 'Pro it is'))]);
    const controller = new ConversationController(appTarget(sessions), 's1', newId);
    await controller.send('Sign me up');
    expect(controller.getView().conversation.asking).toMatchObject({ kind: 'choice', options: ['Free', 'Pro'] });
    await controller.send('Pro');
    expect(calls.slice(-1)).toEqual([['message', 's1', 'Pro']]);
    expect(controller.getView().conversation.asking).toBeNull();
  });

  it('answers a form with a settings change, and only a form', async () => {
    const { sessions, calls } = fakeSessions([asked({ kind: 'form', prompt: 'Your seats', schema: { properties: { seats: { type: 'integer' } } } }), turn()]);
    const controller = new ConversationController(appTarget(sessions), 's1', newId);
    await controller.send('Quote me');
    expect(await controller.answerForm({ seats: 4 })).toBe(true);
    expect(calls.slice(-1)).toEqual([['settings', 's1', { seats: 4 }]]);
    expect(await controller.answerForm({ seats: 5 })).toBe(false);
  });

  it('sends a file question to the web, and sends nothing', async () => {
    const { sessions, calls } = fakeSessions([asked({ kind: 'file', prompt: 'Which file?', accept: ['.csv'] })]);
    const controller = new ConversationController(appTarget(sessions), 's1', newId);
    await controller.send('Report');
    expect(await controller.send('here it is')).toBe(false);
    expect(texts(controller).slice(-1)).toEqual([`error:${FILE_ON_THE_WEB}`]);
    expect(calls.filter(call => call[0] === 'message')).toHaveLength(1);
  });
});

describe('across navigation and the background', () => {
  beforeEach(() => { ids = 0; forgetConversations(); });

  it('reads a turn lost while away back from the server, and never sends it again', async () => {
    const { sessions, calls } = fakeSessions([
      async options => { options.onEvent({ type: 'RUN_STARTED' }); throw new Error(RUN_CUT_SHORT); }
    ], { uid: 's1', state: 'open', asking: null });
    const controller = new ConversationController(appTarget(sessions), 's1', newId);
    await controller.send('While I was away');
    expect(texts(controller).slice(-1)).toEqual([`error:${RUN_CUT_SHORT}`]);
    await controller.foreground();
    expect(calls.map(call => call[0])).toEqual(['message', 'describe', 'messages']);
    expect(texts(controller)).toEqual(['message:Earlier', 'message:Answered earlier']);
    // Once read back, coming back again reads nothing more.
    await controller.foreground();
    expect(calls).toHaveLength(3);
  });

  it('holds a conversation across navigation, bounded, and forgets them all at sign-out', () => {
    const { sessions } = fakeSessions([]);
    const make = () => new ConversationController(appTarget(sessions), null, newId);
    const first = conversationFor('app:d1:new:1', make);
    expect(conversationFor('app:d1:new:1', make)).toBe(first);
    holdAs('app:d1:s1', first);
    expect(conversationFor('app:d1:s1', make)).toBe(first);
    for (let i = 0; i < HELD_LIMIT + 4; i += 1) conversationFor(`app:d1:new:x${i}`, make);
    expect(heldCount()).toBeLessThanOrEqual(HELD_LIMIT);
    forgetConversations();
    expect(heldCount()).toBe(0);
    expect(conversationFor('app:d1:new:1', make)).not.toBe(first);
  });
});

describe('applications shared with you, from the server (decided 15 October 2026)', () => {
  it('lists every shared deployment, live, paused or gone, and offers nothing for one it cannot read as live', async () => {
    const asked: string[] = [];
    const client = (async (path: string) => {
      asked.push(path);
      return {
        shared: [
          { uid: 'd1', agentspec_uid: 'a1', agentspec_name: 'Desk', state: 'live', says: '', owner: { uid: 'u1', name: 'Ada', handle: 'ada' } },
          { uid: 'd2', agentspec_uid: 'a2', agentspec_name: 'Shop', state: 'paused', says: 'Paused by its owner: nothing is sent to it now.', owner: { uid: 'u2', handle: 'bo' } },
          { uid: 'd3', agentspec_uid: 'a3', agentspec_name: 'Odd', state: 'weird', owner: {} },
          { agentspec_uid: 'a4' }
        ],
        gone: [{ uid: 'd5', agentspec_uid: 'a5', state: 'gone', says: 'No longer deployed.' }]
      };
    }) as never;
    const listed = await listShared(client);
    expect(asked).toEqual(['/api/ai-agents/v1/agents/deployments/shared']);
    expect(listed.map(item => [item.uid, item.state, item.ownerName])).toEqual([
      ['d1', 'live', 'Ada'], ['d2', 'paused', '@bo'], ['d3', 'paused', ''], ['d5', 'gone', '']
    ]);
    expect(listed[2]?.says).toBe('Nothing is sent to it now.');
  });
});

describe('conversation health, measured without words', () => {
  it('measures each turn, a Stop and a lost stream read back, and sends them as OTLP without words', async () => {
    const told: unknown[] = [];
    const recovered = jest.fn();
    const measures = { turn: (m: unknown) => told.push(m), recovered };
    let release: () => void = () => {};
    const { sessions } = fakeSessions([
      turn(...words('a1', 'A private answer')),
      options => new Promise<void>(resolve => { options.onEvent({ type: 'RUN_STARTED' }); release = resolve; }),
      async () => { throw new TypeError('Network request failed'); },
      turn(...words('a2', 'Read back'))
    ], { uid: 's1', state: 'paused', asking: null });
    const controller = new ConversationController(appTarget(sessions), 's1', newId, measures);
    await controller.send('A private question');
    expect(told[0]).toMatchObject({ surface: 'application', failure: null, stopLatencyMs: null });
    expect((told[0] as { firstTokenMs: number }).firstTokenMs).toBeGreaterThanOrEqual(0);
    const second = controller.send('Next');
    await settled();
    await controller.stop();
    release();
    await second;
    expect(told[1]).toMatchObject({ answerMs: null, failure: null });
    expect((told[1] as { stopLatencyMs: number }).stopLatencyMs).toBeGreaterThanOrEqual(0);
    await controller.send('Third');
    expect(told[2]).toMatchObject({ failure: 'network' });
    await controller.foreground();
    expect(recovered).toHaveBeenCalledTimes(1);
    expect(told).toHaveLength(4);
    expect(JSON.stringify(told)).not.toMatch(/private|Next|Third/);

    const posted: { url: string; body: string; auth: string }[] = [];
    setMetricsSink({
      baseUrl: 'https://run.test/', getAccessToken: () => 'tok', resource: { 'service.name': 'datalayer-mobile' },
      fetch: (async (url: string, init: RequestInit) => {
        posted.push({ url, body: String(init.body), auth: (init.headers as Record<string, string>).Authorization ?? '' });
        return new Response('{}');
      }) as never
    });
    (told as never[]).forEach(m => runMetrics.turn(m));
    runMetrics.recovered();
    await flushRunMetrics();
    expect(posted).toHaveLength(1);
    const [sent] = posted;
    expect(sent?.url).toBe('https://run.test/api/otel/v1/otlp/v1/metrics');
    expect(sent?.auth).toBe('Bearer tok');
    expect(sent?.body).toContain('datalayer.client.run.failures');
    expect(sent?.body).not.toMatch(/private|question/);
    await flushRunMetrics();
    expect(posted).toHaveLength(1);
    setMetricsSink(null);
  });
});
