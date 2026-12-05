#!/usr/bin/env node
/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

// After the Maestro flows: stop the computers the test account started for its own conversations
// with the chat test agent (E2E_CHAT_AGENT, its slug; named `conversation-<deployment uid's first 8>` by ai-agents),
// so a flow's runtime lives minutes, not until its 10 credits are spent. Its owner's always-on computer
// (`always-on-…`) and every other runtime are left alone. Says only how many it stopped; never a token.
const E2E_TOKEN = process.env.E2E_TOKEN;
const E2E_CHAT_AGENT = process.env.E2E_CHAT_AGENT;
const E2E_RUNTIMES_URL = process.env.E2E_RUNTIMES_URL;
if (!E2E_TOKEN || !E2E_CHAT_AGENT || !E2E_RUNTIMES_URL) {
  console.error('E2E_TOKEN, E2E_CHAT_AGENT and E2E_RUNTIMES_URL are needed.');
  process.exit(1);
}
const headers = { Authorization: `Bearer ${E2E_TOKEN}`, Accept: 'application/json' };
const read = async (path) => {
  const response = await fetch(`${E2E_RUNTIMES_URL}${path}`, { headers });
  if (!response.ok) throw new Error(`${path.split('?')[0]}: ${response.status}`);
  return response.json();
};
const { deployments = [] } = await read('/api/ai-agents/v1/agents/deployments');
const chat = deployments.find(d => d.slug === E2E_CHAT_AGENT && d.target === 'hosted');
if (!chat) throw new Error(`The chat test agent ${E2E_CHAT_AGENT} is not among the test account's deployments.`);
const name = `conversation-${String(chat.uid).slice(0, 8)}`;
const { runtimes = [] } = await read('/api/runtimes/v1/runtimes');
const ours = runtimes.filter(r => r.deployment_uid === chat.uid && r.given_name === name);
for (const runtime of ours) {
  const response = await fetch(`${E2E_RUNTIMES_URL}/api/runtimes/v1/runtimes/${encodeURIComponent(runtime.runtime_name)}`, {
    method: 'DELETE',
    headers
  });
  if (!response.ok && response.status !== 404) throw new Error(`A conversation runtime was not stopped: ${response.status}`);
}
console.log(`Conversation runtimes stopped: ${ours.length}.`);
