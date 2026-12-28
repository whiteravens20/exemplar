import { describe, it, expect, vi } from 'vitest';
import { Collection, Events } from 'discord.js';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/utils/reaction-role-manager.js', () => ({
  default: { forgetMessages: vi.fn(async () => undefined) },
}));

import event from '../src/events/messageDeleteBulk.js';
import reactionRoles from '../src/utils/reaction-role-manager.js';

describe('messages deleted in bulk', () => {
  it('lose their reaction roles like one that is deleted alone', async () => {
    const guild = { id: 'guild-1' };

    expect(event.name).toBe(Events.MessageBulkDelete);
    await event.execute(new Collection([['m1', {}], ['m2', {}]]), { guild });

    expect(reactionRoles.forgetMessages).toHaveBeenCalledExactlyOnceWith(
      guild,
      ['m1', 'm2'],
      'messageDeleted'
    );
  });
});
