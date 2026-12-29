import fs from 'node:fs';
import { describe, it, expect } from 'vitest';

const FOLDER = new URL('../migrations/', import.meta.url);

/** Every column that holds a time, with the type the migrations leave it in. */
function timeColumns(): Record<string, string> {
  const types: Record<string, string> = {};
  for (const file of fs.readdirSync(FOLDER).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = fs.readFileSync(new URL(file, FOLDER), 'utf8').replace(/--.*$/gm, '');
    for (const [, table, columns] of sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)) {
      for (const [, column, type] of columns.matchAll(/^\s*(\w+) (TIMESTAMP(?:TZ)?)\b/gm)) {
        types[`${table}.${column}`] = type;
      }
    }
    for (const [, table, changes] of sql.matchAll(/ALTER TABLE (\w+)([^;]*);/g)) {
      for (const [, column, type] of changes.matchAll(/ALTER COLUMN (\w+) TYPE (\w+)/g)) {
        types[`${table}.${column}`] = type;
      }
    }
  }
  return types;
}

describe('the times in the database', () => {
  const columns = Object.entries(timeColumns());

  it('are all found', () => {
    expect(columns).toHaveLength(12);
  });

  // Without a zone a time written by the database is read as one of the bot's zone.
  it.each(columns)('%s has a time zone', (_column, type) => {
    expect(type).toBe('TIMESTAMPTZ');
  });
});
