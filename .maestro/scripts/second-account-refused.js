// Pause/reset authorization: a second account calling the owner's controls is refused.
var listed = http.get(E2E_RUNTIMES_URL + '/api/ai-agents/v1/agents/deployments', {
  headers: { Authorization: 'Bearer ' + E2E_TOKEN }
});
if (listed.status !== 200) throw new Error('The owner could not list deployments: ' + listed.status);
var mine = json(listed.body).deployments.filter(function (d) { return d.slug === E2E_LIFECYCLE_AGENT && d.target === 'hosted'; });
if (!mine.length) throw new Error('The pause flow\'s agent is not among the test account\'s deployments: ' + E2E_LIFECYCLE_AGENT);
var deployment = mine[0];
var headers = { Authorization: 'Bearer ' + E2E_SECOND_TOKEN, 'Content-Type': 'application/json' };
var paused = http.request(E2E_RUNTIMES_URL + '/api/ai-agents/v1/agents/deployments/' + deployment.uid, {
  method: 'PATCH', headers: headers, body: JSON.stringify({ version: deployment.version, state: 'paused' })
});
if (paused.status !== 403 && paused.status !== 404) throw new Error('A second account paused the owner\'s deployment: ' + paused.status);
var reset = http.post(E2E_RUNTIMES_URL + '/api/ai-agents/v1/agents/deployments/' + deployment.uid + '/reset', {
  // A valid body (nothing confirmed), so that only ownership can refuse it: {} was a 422.
  headers: headers, body: JSON.stringify({ conversations: 0, schedules: 0 })
});
if (reset.status !== 403 && reset.status !== 404) throw new Error('A second account reset the owner\'s deployment: ' + reset.status);
output.refused = paused.status + ' ' + reset.status;
