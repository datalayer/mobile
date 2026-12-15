/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

import { createClient } from '../api/client';
import {
  protocolActivityDetail, protocolActivityRowOf, readProtocolActivity, signedRequestHealthOf, testMerchantsOf
} from '../api/protocolActivity';

const operation = {
  uid: 'event-1',
  at: '2026-10-13T09:00:00Z',
  app_uid: 'app-1',
  deployment_uid: 'dep-1',
  method: 'pap.operation.confirmed',
  decision: 'allowed',
  outcome: 'ok',
  trace_id: '0123456789abcdef0123456789abcdef',
  redacted_arguments: { password: '[redacted]' },
  client_info: {
    role: 'personal_agent',
    domain: 'northstar.example',
    company: 'https://northstar.example/private/orders/42?token=secret',
    operation_id: 'return-42',
    revision: 'rev_3',
    // Who approved, on the row (Operations 3, datalayer_common.pap_events): the person, and the approval's reference.
    approver: 'user',
    approval_reference: 'apr_Q2x9',
    code: 'authorization_code_that_must_not_render',
    key_id: 'key-that-must-not-render',
    access_token: 'token-that-must-not-render',
    proof: 'proof-that-must-not-render',
    scopes: 'orders:write'
  }
};

describe('protocol Activity', () => {
  it('keeps exact safe attribution and drops sensitive audit fields', () => {
    const row = protocolActivityRowOf(operation);
    expect(row).toEqual({
      uid: 'event-1',
      at: '2026-10-13T09:00:00Z',
      appUid: 'app-1',
      deploymentUid: 'dep-1',
      protocol: 'pap',
      kind: 'operation',
      counterpart: 'northstar.example',
      title: 'Change confirmed',
      outcome: 'Allowed · Succeeded',
      operationRef: 'return-42',
      revision: 'rev_3',
      approver: 'user',
      approvalReference: 'apr_Q2x9',
      amount: null,
      currency: ''
    });
    const rendered = JSON.stringify(row);
    for (const secret of ['private/orders', 'authorization_code', 'key-that', 'token-that', 'proof-that', 'orders:write', 'trace_id', 'password']) {
      expect(rendered).not.toContain(secret);
    }
    expect(protocolActivityDetail(row!)).toBe('northstar.example · Reference return-42 · revision rev_3 · approved by you · approval apr_Q2x9');
  });

  it('says when the agent approved on a standing permission, and when the company declined an approval', () => {
    const byAgent = protocolActivityRowOf({ ...operation, client_info: { ...operation.client_info, approver: 'agent' } });
    expect(protocolActivityDetail(byAgent!)).toContain('approved by your agent on your standing permission');
    const declined = protocolActivityRowOf({
      ...operation, method: 'pap.error', decision: 'refused', outcome: 'error',
      client_info: { ...operation.client_info, code: 'approval_declined' }
    });
    expect(declined).toMatchObject({ kind: 'operation', title: 'Approval declined by the company', approver: 'user' });
    expect(protocolActivityRowOf({ ...operation, method: 'pap.error', client_info: { ...operation.client_info, code: 'other' } })).toBeNull();
  });

  it('reads no revision from a numbered one and no approver it does not know', () => {
    const row = protocolActivityRowOf({ ...operation, client_info: { ...operation.client_info, revision: 3, approver: 'robot' } });
    expect(row).toMatchObject({ revision: null, approver: null, approvalReference: '' });
  });

  it('uses only a hostname and validates a purchase receipt amount', () => {
    const row = protocolActivityRowOf({
      ...operation,
      uid: 'receipt-1',
      method: 'ucp.checkout.completed',
      client_info: {
        role: 'personal_agent',
        company: 'https://shop.example/a/full/path?checkout=secret',
        amount: 2599,
        currency: 'USD'
      }
    });
    expect(row?.counterpart).toBe('shop.example');
    expect(row?.kind).toBe('receipt');
    expect(protocolActivityDetail(row!)).toBe('shop.example · USD 25.99');
  });

  it('fails closed for unknown events, missing ownership, or malformed counterparts', () => {
    expect(protocolActivityRowOf({ ...operation, method: 'pap.future.secret' })).toBeNull();
    expect(protocolActivityRowOf({ ...operation, app_uid: '' })).toBeNull();
    const row = protocolActivityRowOf({ ...operation, client_info: { role: 'personal_agent', company: '/orders/secret' } });
    expect(row?.counterpart).toBe('Counterpart not known');
  });

  it('reads each protocol vocabulary and returns one sorted redacted list', async () => {
    const fetcher = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const method = new URL(url).searchParams.get('method')!;
      const protocol = method.slice(0, 3) === 'pap' ? 'pap' : method.slice(0, 4) as 'pact' | 'ucp.' | 'acp.';
      const event = protocol === 'pap' ? operation : null;
      return new Response(JSON.stringify({ items: event ? [event] : [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const client = createClient({ baseUrl: 'https://run.test', getAccessToken: () => 'person', fetch: fetcher as typeof fetch });
    const rows = await readProtocolActivity(client);
    expect(rows).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(expect.arrayContaining([
      'https://run.test/api/ai-agents/v1/server/audit?method=pap.*&limit=50',
      'https://run.test/api/ai-agents/v1/server/audit?method=pact.*&limit=50',
      'https://run.test/api/ai-agents/v1/server/audit?method=ucp.*&limit=50',
      'https://run.test/api/ai-agents/v1/server/audit?method=acp.*&limit=50'
    ]));
  });

  it('projects only the latest safe merchant and signed-request diagnostics for one application', () => {
    const base = protocolActivityRowOf(operation)!;
    const merchant = protocolActivityRowOf({
      ...operation,
      uid: 'merchant-1', method: 'acp.checkout.completed', at: '2026-10-13T10:00:00Z',
      client_info: { role: 'personal_agent', domain: 'shop.example', amount: 500, currency: 'EUR' }
    })!;
    const signed = protocolActivityRowOf({
      ...operation,
      uid: 'signed-1', method: 'pact.request.signed', at: '2026-10-13T11:00:00Z', decision: 'allowed', outcome: 'ok',
      client_info: { role: 'personal_agent', domain: 'air.example', key_id: 'never-returned', status: 200 }
    })!;
    const olderSigned = { ...signed, uid: 'signed-older', at: '2026-10-12T11:00:00Z', outcome: 'Refused' };
    const otherApp = { ...merchant, uid: 'other', appUid: 'app-2', counterpart: 'other.example' };
    const rows = [signed, olderSigned, merchant, base, otherApp];
    expect(testMerchantsOf(rows, 'app-1')).toEqual([
      { protocol: 'acp', counterpart: 'shop.example', lastAt: merchant.at, outcome: merchant.outcome }
    ]);
    expect(signedRequestHealthOf(rows, 'app-1')).toEqual([
      { protocol: 'pact', counterpart: 'air.example', lastAt: signed.at, outcome: 'Allowed · Succeeded' }
    ]);
    expect(JSON.stringify(signedRequestHealthOf(rows, 'app-1'))).not.toContain('never-returned');
  });
});
