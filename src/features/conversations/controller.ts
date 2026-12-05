/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

/**
 * One conversation on the phone: Agent Runtimes'
 * portable clients and conversation reducer, driven for a screen. No React:
 * a screen subscribes to it.
 *
 * - An application's conversation is a session of its agent on its runtime
 *   (the Session API, under the agent's ULID): started with the first message, then a message per turn; a question it
 *   asks is answered by a message (text, a choice) or a settings change (a
 *   form); a file question is answered on the web. The agent's ULID is read
 *   from its runtime when the conversation is first asked for something.
 * - A standalone agent's is a thread of its AG-UI mount: each run carries the
 *   conversation so far; there is no session to reopen or end.
 * - Stop pauses the turn's session on the runtime. Reopening reads the
 *   session and its messages first and resumes only a paused session or one
 *   the runtime no longer holds. Nothing is ever sent
 *   again by itself: a turn the phone lost while away is read back from the
 *   server, never repeated.
 * - Kept in memory only: nothing of a conversation is written to the device.
 */

import {
  emptyConversation,
  endsRun,
  reduceConversation,
  RunMeter,
  RuntimeRefusal,
  withError,
  withPrompt,
  withTurnEnded,
  type AgentRunClient,
  type AgUiEvent,
  type AgentSessionsClient,
  type ConversationState,
  type RunMeasure
} from '@datalayer/agent-runtimes/lib/portable';

export type AppTarget = {
  kind: 'app';
  /** The agent's sessions on its runtime, once the runtime has said the agent's ULID; asked once. */
  sessions: () => Promise<AgentSessionsClient>;
  deploymentUid: string;
  agentspecUid: string;
  version: number;
};

export type AgentTarget = { kind: 'agent'; runs: AgentRunClient };

/** What a screen draws besides the conversation. */
export type ConversationView = {
  conversation: ConversationState;
  /** Reading the conversation from the server. */
  opening: boolean;
  /** The session's uid, once there is one (an agent: its thread). */
  uid: string | null;
  /** The session is over for good. */
  ended: boolean;
};

/** Said when a second prompt is sent while a turn runs. */
export const ONE_TURN_AT_A_TIME = 'Wait for this answer, or stop it, before sending another message.';
/** Said for a file question: the phone answers none. */
export const FILE_ON_THE_WEB =
  'This question asks for a file. Files are answered on the web in this release: open the conversation there to answer it.';

const isAbort = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError';

/** The agent's sessions for a turn: none asked of once the turn was let go or stopped while its ULID was read. */
async function sessionsFor(target: AppTarget, signal: AbortSignal): Promise<AgentSessionsClient> {
  const sessions = await target.sessions();
  if (signal.aborted) {
    const stopped = new Error('The turn was stopped before it was sent.');
    stopped.name = 'AbortError';
    throw stopped;
  }
  return sessions;
}

export class ConversationController {
  private view: ConversationView;
  private readonly listeners = new Set<() => void>();
  private abort: AbortController | null = null;
  /**
   * Streams whose run already said how it ended, still open until the
   * runtime closes them. The turn is over at RUN_FINISHED or RUN_ERROR, not
   * when the response closes: on Android expo/fetch did not report the end
   * of a stream the runtime had closed, and the turn stayed running with its
   * answer shown (the Maestro flow, 16 October 2026). They are not cut here
   * (the runtime settles the turn's record before closing), only on dispose.
   */
  private readonly told = new Set<AbortController>();
  /** A turn's stream was lost (the app went away, the network dropped): read back, never resent. */
  private lost = false;
  /** The turn streaming now, measured without its words. */
  private meter: RunMeter | null = null;

  constructor(
    readonly target: AppTarget | AgentTarget,
    uid: string | null,
    private readonly newId: () => string,
    /** Where a measured turn and a lost stream read back are told; nothing of their words. */
    private readonly measures: { turn: (measure: RunMeasure) => void; recovered: () => void } = {
      turn: () => undefined,
      recovered: () => undefined
    }
  ) {
    this.view = { conversation: emptyConversation(), opening: false, uid, ended: false };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getView = (): ConversationView => this.view;

  private set(change: Partial<ConversationView>): void {
    this.view = { ...this.view, ...change };
    for (const listener of [...this.listeners]) listener();
  }

  private apply = (event: AgUiEvent): void => {
    this.meter?.event(event);
    if (endsRun(event) && this.abort) {
      this.told.add(this.abort);
      this.abort = null;
      const meter = this.meter;
      this.meter = null;
      if (meter) this.measures.turn(meter.read());
    }
    const conversation = reduceConversation(this.view.conversation, event);
    const session = conversation.session;
    // The runtime names the session it opened by its ULID (`session_uid`, under the agent's ULID).
    const minted = session && typeof session.session_uid === 'string' && session.session_uid ? session.session_uid : null;
    const uid = this.view.uid ?? minted;
    this.set({ conversation, uid });
  };

  get running(): boolean {
    return this.view.conversation.running || this.abort !== null;
  }

  /**
   * Read an application's conversation from the server: what the session
   * holds while it is open; a paused session, or one the runtime no longer
   * holds, resumed. An agent's thread has nothing to read.
   */
  async open(): Promise<void> {
    const uid = this.view.uid;
    if (this.target.kind !== 'app' || !uid) {
      return;
    }
    this.set({ opening: true });
    try {
      const sessions = await this.target.sessions();
      let described: Record<string, unknown> | null = null;
      try {
        described = await sessions.describe(uid);
      } catch (error) {
        if (!(error instanceof RuntimeRefusal && error.status === 404)) throw error;
      }
      if (!described || described.state === 'paused') {
        // Not held, or paused: resumed, its conversation said by the stream's snapshot.
        this.set({ conversation: emptyConversation() });
        await this.stream(signal => sessions.resume(uid, { onEvent: this.apply, signal }));
        return;
      }
      const messages = await sessions.messages(uid);
      let conversation = reduceConversation(emptyConversation(), {
        type: 'MESSAGES_SNAPSHOT',
        messages: messages.map(message => ({ id: message.id, role: message.role, content: message.content }))
      });
      conversation = reduceConversation(conversation, { type: 'CUSTOM', name: 'agent.session', value: described });
      // A turn still running elsewhere is not followed here: it is read again once it ends.
      this.set({ conversation });
    } catch (error) {
      this.set({ conversation: withError(this.view.conversation, error instanceof Error ? error.message : String(error)) });
    } finally {
      this.lost = false;
      this.set({ opening: false });
    }
  }

  /** Send the person's words: a new turn, or (for an application) the answer to its text or choice question. */
  async send(words: string): Promise<boolean> {
    const said = words.trim();
    if (!said || this.view.ended) {
      return false;
    }
    if (this.running || this.view.opening) {
      this.set({ conversation: withError(this.view.conversation, ONE_TURN_AT_A_TIME) });
      return false;
    }
    if (this.view.conversation.asking?.kind === 'file') {
      this.set({ conversation: withError(this.view.conversation, FILE_ON_THE_WEB) });
      return false;
    }
    const before = this.view.conversation;
    this.set({ conversation: withPrompt(before, this.newId(), said) });
    if (this.target.kind === 'agent') {
      const { runs } = this.target;
      const thread = this.view.uid ?? this.newId();
      this.set({ uid: thread });
      const turns = this.view.conversation.items.flatMap(item =>
        item.kind === 'message' ? [{ id: item.id, role: item.role, content: item.text }] : []
      );
      await this.stream(signal => runs.run(thread, this.newId(), turns, { onEvent: this.apply, signal }));
      return true;
    }
    const target = this.target;
    const { deploymentUid, agentspecUid, version } = target;
    const uid = this.view.uid;
    // The turn runs from now (one at a time), the agent's ULID read first when it is not yet.
    if (!uid) {
      // The runtime mints the session's uid (a ULID): its `agent.session`
      // event, the stream's first, names it to `apply`.
      await this.stream(async signal =>
        (await sessionsFor(target, signal)).start({ deploymentUid, agentspecUid, version, opener: said }, { onEvent: this.apply, signal })
      );
    } else {
      await this.stream(async signal => (await sessionsFor(target, signal)).message(uid, said, { onEvent: this.apply, signal }));
    }
    return true;
  }

  /** Answer a form question with its values: a settings change (the Session API's answer to a form). */
  async answerForm(values: Record<string, unknown>): Promise<boolean> {
    const uid = this.view.uid;
    if (this.target.kind !== 'app' || !uid || this.view.conversation.asking?.kind !== 'form' || this.running) {
      return false;
    }
    const target = this.target;
    await this.stream(async signal => (await sessionsFor(target, signal)).changeSettings(uid, values, { onEvent: this.apply, signal }));
    return true;
  }

  /**
   * Stop the turn: the stream is cancelled here and on the runtime (the
   * session's Stop, which pauses it, or the agent thread's terminate); the
   * turn is said as stopped and the next message goes on with it. Returns how long the runtime took.
   */
  async stop(): Promise<number> {
    if (!this.running) {
      return 0;
    }
    const started = Date.now();
    const meter = this.meter;
    this.meter = null;
    this.abort?.abort();
    this.abort = null;
    const uid = this.view.uid;
    this.set({ conversation: withTurnEnded(this.view.conversation, 'stopped') });
    if (uid) {
      try {
        if (this.target.kind === 'app') {
          await (await this.target.sessions()).stop(uid);
        } else {
          await this.target.runs.terminate(uid);
        }
      } catch (error) {
        this.set({ conversation: withError(this.view.conversation, error instanceof Error ? error.message : String(error)) });
      }
    }
    const latency = Date.now() - started;
    if (meter) {
      meter.stopped(latency);
      this.measures.turn(meter.read());
    }
    return latency;
  }

  /** End an application's conversation for good: the runtime deletes it and answers its export. */
  async end(): Promise<void> {
    const uid = this.view.uid;
    if (this.target.kind !== 'app' || !uid) {
      return;
    }
    if (this.running) {
      await this.stop();
    }
    await (await this.target.sessions()).remove(uid);
    this.set({ ended: true });
  }

  /**
   * The app came back to the foreground. A turn whose stream was lost while
   * it was away is read back from the server — never sent again.
   */
  async foreground(): Promise<void> {
    if (this.lost && !this.abort) {
      this.measures.recovered();
      await this.open();
    }
  }

  /** Let it go (sign-out, too many held): its stream is cancelled here only, nothing is sent. */
  dispose(): void {
    this.abort?.abort();
    this.abort = null;
    for (const lingering of this.told) lingering.abort();
    this.told.clear();
    this.listeners.clear();
  }

  private async stream(run: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const abort = new AbortController();
    this.abort = abort;
    const meter = new RunMeter(this.target.kind === 'app' ? 'application' : 'agent');
    this.meter = meter;
    try {
      await run(abort.signal);
    } catch (error) {
      // A run already ended is not failed by what happens to its stream afterwards.
      if (abort.signal.aborted || isAbort(error) || this.told.has(abort)) {
        return;
      }
      meter.failure(error);
      if (error instanceof RuntimeRefusal) {
        this.set({ conversation: withError(this.view.conversation, error.message) });
        return;
      }
      // The stream was lost — cut short, the network gone, the app away. For
      // an application it is read back; for an agent it is said.
      this.lost = this.target.kind === 'app';
      this.set({ conversation: withError(this.view.conversation, error instanceof Error ? error.message : String(error)) });
    } finally {
      this.told.delete(abort);
      if (this.abort === abort) {
        this.abort = null;
      }
      // A turn stopped is told by Stop, with its latency; one let go (sign-out) is not told.
      if (this.meter === meter) {
        this.meter = null;
        if (!abort.signal.aborted) this.measures.turn(meter.read());
      }
    }
  }
}
