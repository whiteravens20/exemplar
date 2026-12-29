import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import { validateVerdict } from '../src/utils/ai-moderation.js';

describe('the rule a verdict names', () => {
  it('is no longer than the staff log can take: the database refuses the whole entry', () => {
    const sql = fs.readFileSync(
      new URL('../migrations/005_dashboard_logs.sql', import.meta.url),
      'utf8'
    );
    const most = Number(sql.match(/ai_rule VARCHAR\((\d+)\)/)?.[1]);
    expect(most).toBeGreaterThan(0);

    const verdict = validateVerdict({ action: 'warn', reason: 'spam', rule: 'x'.repeat(500) });

    expect(verdict?.rule?.length).toBeGreaterThan(0);
    expect(verdict?.rule?.length).toBeLessThanOrEqual(most);
  });
});
