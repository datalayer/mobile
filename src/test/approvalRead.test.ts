/*
 * Copyright (c) 2026 Datalayer, Inc.
 * Distributed under the terms of the Modified BSD License.
 */

import { approvalOf, listPending, markRead } from '../api/approvals';
import { attachSocket, settleAnswer } from '../realtime/channel';

describe('the server-owned approval read state', () => {
  it('marks the exact approval over the websocket', async () => {
    const sent: Record<string, unknown>[] = [];
    attachSocket({ send: text => sent.push(JSON.parse(text)) });
    const marked = markRead('approval / 1');
    expect(sent).toEqual([{ type: 'tool_approval_read', approvalId: 'approval / 1', read: true }]);
    settleAnswer({ type: 'tool_approval_read', data: { approval: { id: 'approval / 1', status: 'pending', read: true } } });
    await expect(marked).resolves.toMatchObject({ id: 'approval / 1', read: true });
    attachSocket(null);
  });

  it('says why one could not be marked', async () => {
    attachSocket({ send: () => undefined });
    const marked = markRead('a-1');
    settleAnswer({ type: 'tool_approval_read', error: 'This approval is not yours.', status: 403 });
    await expect(marked).rejects.toThrow('This approval is not yours.');
    attachSocket(null);
    await expect(markRead('a-1')).rejects.toThrow('Not connected.');
  });

  it('reads persisted read state while keeping pending approvals oldest first', async () => {
    const client = (async () => ({
      approvals: [
        { id: 'new', status: 'pending', read: true, created_at: '2026-10-14T11:00:00Z' },
        { id: 'done', status: 'approved', read: false, created_at: '2026-10-14T09:00:00Z' },
        { id: 'old', status: 'pending', read: false, created_at: '2026-10-14T10:00:00Z' }
      ]
    })) as unknown as Parameters<typeof listPending>[0];

    await expect(listPending(client)).resolves.toEqual([
      expect.objectContaining({ id: 'old', read: false }),
      expect.objectContaining({ id: 'new', read: true })
    ]);
  });

  it('defaults an absent read marker to unread', () => {
    expect(approvalOf({ id: 'a-1' }).read).toBe(false);
  });
});
