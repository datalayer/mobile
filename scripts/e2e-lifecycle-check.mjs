#!/usr/bin/env node
/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

// Before the Maestro flows: say, in the run's annotations, whether the pause/reset flow's agent
// (E2E_LIFECYCLE_APP, its name or slug) is among the test account's deployments, and how a second
// account's pause and reset of it are answered, as .maestro/scripts/second-account-refused.js asks
// them. Maestro reports a failed script as "Unknown error", so this is where the reason is read.
// Never prints a token, nor the agent's name.
const { E2E_TOKEN, E2E_SECOND_TOKEN, E2E_LIFECYCLE_APP, E2E_RUNTIMES_URL } = process.env;
if (!E2E_TOKEN || !E2E_SECOND_TOKEN || !E2E_LIFECYCLE_APP || !E2E_RUNTIMES_URL) {
  console.error('E2E_TOKEN, E2E_SECOND_TOKEN, E2E_LIFECYCLE_APP and E2E_RUNTIMES_URL are needed.');
  process.exit(1);
}
const BASE = `${E2E_RUNTIMES_URL}/api/ai-agents/v1/agents/deployments`;
const listed = await fetch(BASE, { headers: { Authorization: `Bearer ${E2E_TOKEN}`, Accept: 'application/json' } });
if (!listed.ok) {
  console.log(`::warning title=Pause flow::The test account's deployments could not be listed: ${listed.status}`);
  process.exit(0);
}
const { deployments = [] } = await listed.json();
const found = deployments.find(d => d.agentspec_name === E2E_LIFECYCLE_APP || d.slug === E2E_LIFECYCLE_APP);
if (!found) {
  console.log(`::warning title=Pause flow::The agent DATALAYER_MOBILE_E2E_LIFECYCLE_APP names is not among the test account's ${deployments.length} deployments (by name or slug).`);
  process.exit(0);
}
const second = { Authorization: `Bearer ${E2E_SECOND_TOKEN}`, 'Content-Type': 'application/json' };
const paused = await fetch(`${BASE}/${found.uid}`, { method: 'PATCH', headers: second, body: JSON.stringify({ version: found.version, state: 'paused' }) });
const reset = await fetch(`${BASE}/${found.uid}/reset`, { method: 'POST', headers: second, body: JSON.stringify({ conversations: 0, schedules: 0 }) });
const refused = s => s === 403 || s === 404;
const level = refused(paused.status) && refused(reset.status) ? 'notice' : 'warning';
console.log(`::${level} title=Pause flow::Found (${found.target}, ${found.state}, always on: ${found.always_on === true}); a second account's pause answered ${paused.status}, its reset ${reset.status}.`);
