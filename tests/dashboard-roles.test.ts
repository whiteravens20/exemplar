import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('the roles that may see the dashboard', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('ALLOWED_ROLES_FOR_AI', 'role-of-every-member');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('are not those that may use the assistant', async () => {
    // As .env.example has it.
    vi.stubEnv('DASHBOARD_ALLOWED_ROLES', '');

    const { default: configManager } = await import('../src/config/config.js');

    expect(configManager.config.moderation.allowedRoles).toEqual(['role-of-every-member']);
    expect(configManager.config.dashboard.allowedRoles).toEqual([]);
  });

  it('are those of their own setting', async () => {
    vi.stubEnv('DASHBOARD_ALLOWED_ROLES', 'staff, helpers');

    const { default: configManager } = await import('../src/config/config.js');

    expect(configManager.config.dashboard.allowedRoles).toEqual(['staff', 'helpers']);
  });
});
