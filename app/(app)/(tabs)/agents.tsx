/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

import { useRouter, type Href } from 'expo-router';
import { ALWAYS_ON_WORDS, alwaysOnBudgetOf } from '../../../src/api/deployments';
import { agentsOf } from '../../../src/api/runtimes';
import { EmptyState, Screen } from '../../../src/components/primitives';
import { QueryView, Row, SectionTitle } from '../../../src/components/states';
import { useAgentRuntimes, useApplications, useFaces } from '../../../src/features/queries';
import { AppFace } from '../../../src/identity/AppFace';
import { relativeTime } from '../../../src/i18n/time';
import { threadTitle } from '../../../src/api/conversations';
import { useAllThreads, useShared } from '../../../src/features/conversations/useConversation';

export default function Agents() {
  const router = useRouter();
  const applications = useApplications();
  const faces = useFaces();
  const runtimes = useAgentRuntimes();
  const threads = useAllThreads();
  const shared = useShared();
  const refresh = () => {
    void applications.refetch();
    void runtimes.refetch();
    void threads.refetch();
    void shared.refetch();
  };
  return (
    <Screen refreshing={applications.isRefetching || runtimes.isRefetching} onRefresh={refresh}>
      <SectionTitle>Your agents</SectionTitle>
      {/* One list: an agent is an agent however it was launched; always on is an attribute, marked. */}
      <QueryView query={applications}>
        {apps => (
          <QueryView query={runtimes}>
            {list => {
              const agents = agentsOf(apps, list);
              return agents.length === 0 ? (
                <EmptyState title="No agent yet" detail="The agents you ship or launch on Datalayer appear here." />
              ) : (
                agents.map(agent =>
                  agent.from === 'deployment' ? (
                    <Row
                      key={agent.key}
                      leading={<AppFace face={faces.byUid.get(agent.application.appUid)} />}
                      title={agent.application.name || 'Agent'}
                      badge={agent.application.state === 'paused' ? 'Paused' : 'Live'}
                      mark={agent.application.alwaysOn ? ALWAYS_ON_WORDS.label : undefined}
                      detail={
                        agent.application.alwaysOn
                          ? ALWAYS_ON_WORDS.budget(alwaysOnBudgetOf(agent.application.alwaysOn))
                          : undefined
                      }
                      meta={agent.application.deployments.map(d => d.target).join(', ')}
                      onPress={() =>
                        router.push({ pathname: '/apps/[appUid]', params: { appUid: agent.application.appUid } })
                      }
                    />
                  ) : (
                    <Row
                      key={agent.key}
                      title={agent.runtime.givenName || agent.runtime.runtimeName}
                      badge={agent.runtime.state}
                      mark={agent.runtime.alwaysOn ? ALWAYS_ON_WORDS.label : undefined}
                      detail={agent.runtime.agentSpecId || agent.runtime.environment}
                      meta={agent.runtime.startedAt ? `Started ${relativeTime(agent.runtime.startedAt)}` : undefined}
                      onPress={() =>
                        router.push({ pathname: '/agents/[runtimeName]', params: { runtimeName: agent.runtime.runtimeName } })
                      }
                    />
                  )
                )
              );
            }}
          </QueryView>
        )}
      </QueryView>
      <SectionTitle>Your conversations</SectionTitle>
      <QueryView query={threads}>
        {list =>
          list.length === 0 ? (
            <EmptyState
              title="No conversation yet"
              detail="Your conversations with agents, yours or shared with you, appear here."
            />
          ) : (
            list.slice(0, 20).map(thread => (
              <Row
                key={thread.sessionUid}
                leading={<AppFace face={faces.byUid.get(thread.appUid)} />}
                title={threadTitle(thread)}
                meta={`${relativeTime(thread.lastActivityAt)} · ${thread.turns} ${thread.turns === 1 ? 'turn' : 'turns'}`}
                onPress={() =>
                  router.push({
                    pathname: '/apps/[appUid]/sessions/[sessionUid]',
                    params: { appUid: thread.appUid, sessionUid: thread.sessionUid, deployment: thread.deploymentUid }
                  } as unknown as Href)
                }
                accessibilityHint="Opens this conversation where it continues now"
              />
            ))
          )
        }
      </QueryView>
      <SectionTitle>Shared with you</SectionTitle>
      <QueryView query={shared}>
        {list =>
          list.length === 0 ? (
            <EmptyState title="Nothing shared with you" detail="Agents other people invite you to appear here." />
          ) : (
            list.map(item => (
              <Row
                key={`shared-${item.uid}`}
                leading={<AppFace face={faces.byUid.get(item.appUid)} />}
                title={item.appName || 'An agent'}
                badge={item.state === 'live' ? undefined : item.state === 'paused' ? 'Paused' : 'Gone'}
                detail={item.says || (item.ownerName ? `Shared by ${item.ownerName}` : undefined)}
                onPress={
                  item.state === 'live'
                    ? () =>
                        router.push({
                          pathname: '/apps/[appUid]/sessions/[sessionUid]',
                          params: { appUid: item.appUid, sessionUid: 'new', deployment: item.uid }
                        } as unknown as Href)
                    : undefined
                }
                accessibilityHint={item.state === 'live' ? 'Starts a new conversation with this agent' : undefined}
              />
            ))
          )
        }
      </QueryView>
    </Screen>
  );
}
