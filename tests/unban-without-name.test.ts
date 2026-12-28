import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/utils/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../src/db/connection.js', () => ({ default: { isAvailable: () => true } }));

vi.mock('../src/db/repositories/moderation-log-repository.js', () => ({
  default: { record: vi.fn(async () => true) },
}));

import { applyUnban } from '../src/utils/moderation-actions.js';
import moderationLogRepo from '../src/db/repositories/moderation-log-repository.js';
import { t } from '../src/utils/i18n.js';

const USER = '123456789012345678';
const moderator = { id: 'mod', label: 'mod' };

function setup(options: { banned: boolean }) {
  const guild: any = {
    id: 'guild',
    channels: { cache: new Map() },
    bans: {
      remove: vi.fn(async () => {
        if (!options.banned) throw new Error('Unknown Ban');
        return null;
      }),
    },
    client: {
      users: {
        fetch: vi.fn(async () => {
          throw new Error('Service Unavailable');
        }),
      },
    },
  };
  return guild;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('a ban that is lifted while Discord does not say whose it was', () => {
  it('is reported and logged as lifted when the name cannot be fetched', async () => {
    const guild = setup({ banned: true });

    const result = await applyUnban(guild, USER, moderator);

    expect(guild.bans.remove).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    expect(moderationLogRepo.record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'unban', targetUserId: USER, actorId: 'mod' })
    );
  });

  it('is reported as failed when there was no ban to lift', async () => {
    const result = await applyUnban(setup({ banned: false }), USER, moderator);

    expect(result).toEqual({ success: false, content: t('moderation.unban.failed') });
    expect(moderationLogRepo.record).not.toHaveBeenCalled();
  });
});
