import { describe, it, expect, vi } from 'vitest';
import type { StatsData } from '../src/utils/stats-embed.js';

vi.mock('../src/utils/i18n.js', () => ({
  t: (key: string, opts?: Record<string, unknown>) =>
    opts ? `${key}:${JSON.stringify(opts)}` : key,
}));

import { formatStatsEmbed } from '../src/utils/stats-embed.js';

const baseStats: StatsData = {
  total_messages: '10',
  unique_users: '2',
  avg_response_time_ms: '50.5',
};

describe('formatStatsEmbed', () => {
  it('sets embed color, title, footer with day count, and timestamp', () => {
    const json = formatStatsEmbed(baseStats, 7).toJSON();

    expect(json.color).toBe(0x0099ff);
    expect(json.title).toBe('commands.stats.embed.title');
    expect(json.footer).toEqual({ text: 'commands.stats.embed.footer:{"count":7}' });
    expect(json.timestamp).toBeDefined();
  });

  it('parses PostgreSQL string numbers into the overview field', () => {
    const json = formatStatsEmbed(
      {
        total_messages: '150',
        unique_users: '42',
        avg_response_time_ms: '123.45',
      },
      30
    ).toJSON();

    expect(json.fields).toEqual([
      {
        name: 'commands.stats.embed.overview.name',
        value: 'commands.stats.embed.overview.value:{"messages":150,"users":42,"avgMs":123.45}',
        inline: false,
      },
    ]);
  });

  it('falls back to 0 when overview numeric strings are invalid', () => {
    const json = formatStatsEmbed(
      {
        total_messages: 'abc',
        unique_users: '',
        avg_response_time_ms: 'not-a-number',
      },
      1
    ).toJSON();

    expect(json.fields?.[0]).toEqual({
      name: 'commands.stats.embed.overview.name',
      value: 'commands.stats.embed.overview.value:{"messages":0,"users":0,"avgMs":0}',
      inline: false,
    });
  });

  it('formats messages_by_type entries into an inline field', () => {
    const json = formatStatsEmbed(
      {
        ...baseStats,
        messages_by_type: { text: '12', image: 3, invalid: 'nope' },
      },
      7
    ).toJSON();

    const field = json.fields?.find((f) => f.name === 'commands.stats.embed.byType');
    expect(field).toEqual({
      name: 'commands.stats.embed.byType',
      value: '**text:** 12\n**image:** 3\n**invalid:** 0',
      inline: true,
    });
  });

  it('shows noData when messages_by_type is an empty object', () => {
    const json = formatStatsEmbed({ ...baseStats, messages_by_type: {} }, 7).toJSON();

    const field = json.fields?.find((f) => f.name === 'commands.stats.embed.byType');
    expect(field).toEqual({
      name: 'commands.stats.embed.byType',
      value: 'commands.stats.embed.noData',
      inline: true,
    });
  });

  it('omits messages_by_type field when missing or not an object', () => {
    const omitted = formatStatsEmbed(baseStats, 7).toJSON();
    expect(omitted.fields?.some((f) => f.name === 'commands.stats.embed.byType')).toBe(false);

    const nonObject = formatStatsEmbed(
      {
        ...baseStats,
        messages_by_type: 'invalid' as unknown as Record<string, string | number>,
      },
      7
    ).toJSON();
    expect(nonObject.fields?.some((f) => f.name === 'commands.stats.embed.byType')).toBe(false);
  });

  it('formats top_users with username, userId fallback, count fallback, and caps at 5', () => {
    const json = formatStatsEmbed(
      {
        ...baseStats,
        top_users: [
          { username: 'alice', userId: '1', count: '10' },
          { userId: '222', count: 8 },
          { username: 'charlie', userId: '3', count: 'bad' },
          { username: 'dave', userId: '4', count: 4 },
          { username: 'eve', userId: '5', count: '2' },
          { username: 'frank', userId: '6', count: 1 },
        ],
      },
      7
    ).toJSON();

    const field = json.fields?.find((f) => f.name === 'commands.stats.embed.topUsers');
    expect(field).toEqual({
      name: 'commands.stats.embed.topUsers',
      value: '1. alice (10)\n2. 222 (8)\n3. charlie (0)\n4. dave (4)\n5. eve (2)',
      inline: true,
    });
  });

  it('omits top_users field when missing or empty', () => {
    const omitted = formatStatsEmbed(baseStats, 7).toJSON();
    expect(omitted.fields?.some((f) => f.name === 'commands.stats.embed.topUsers')).toBe(false);

    const empty = formatStatsEmbed({ ...baseStats, top_users: [] }, 7).toJSON();
    expect(empty.fields?.some((f) => f.name === 'commands.stats.embed.topUsers')).toBe(false);
  });

  it('sorts peak_hours descending by numeric count and keeps only top 3', () => {
    const json = formatStatsEmbed(
      {
        ...baseStats,
        peak_hours: { '08': '5', '14': '20', '22': '10', '03': '15' },
      },
      7
    ).toJSON();

    const field = json.fields?.find((f) => f.name === 'commands.stats.embed.peakHours');
    expect(field).toEqual({
      name: 'commands.stats.embed.peakHours',
      value: [
        'commands.stats.embed.peakHour:{"hour":"14","count":20}',
        'commands.stats.embed.peakHour:{"hour":"03","count":15}',
        'commands.stats.embed.peakHour:{"hour":"22","count":10}',
      ].join('\n'),
      inline: false,
    });
  });

  it('shows noData when peak_hours is an empty object', () => {
    const json = formatStatsEmbed({ ...baseStats, peak_hours: {} }, 7).toJSON();

    const field = json.fields?.find((f) => f.name === 'commands.stats.embed.peakHours');
    expect(field).toEqual({
      name: 'commands.stats.embed.peakHours',
      value: 'commands.stats.embed.noData',
      inline: false,
    });
  });

  it('omits peak_hours field when missing or not an object', () => {
    const omitted = formatStatsEmbed(baseStats, 7).toJSON();
    expect(omitted.fields?.some((f) => f.name === 'commands.stats.embed.peakHours')).toBe(false);

    const nonObject = formatStatsEmbed(
      {
        ...baseStats,
        peak_hours: 123 as unknown as Record<string, string | number>,
      },
      7
    ).toJSON();
    expect(nonObject.fields?.some((f) => f.name === 'commands.stats.embed.peakHours')).toBe(false);
  });

  it('formats top_commands with slash prefix, count fallback, and caps at 5', () => {
    const json = formatStatsEmbed(
      {
        ...baseStats,
        top_commands: [
          { command: 'help', count: '25' },
          { command: 'stats', count: 'bad' },
          { command: 'ping', count: 10 },
          { command: 'info', count: '5' },
          { command: 'ask', count: 2 },
          { command: 'extra', count: 1 },
        ],
      },
      7
    ).toJSON();

    const field = json.fields?.find((f) => f.name === 'commands.stats.embed.topCommands');
    expect(field).toEqual({
      name: 'commands.stats.embed.topCommands',
      value: '1. /help (25)\n2. /stats (0)\n3. /ping (10)\n4. /info (5)\n5. /ask (2)',
      inline: false,
    });
  });

  it('omits top_commands field when missing or empty', () => {
    const omitted = formatStatsEmbed(baseStats, 7).toJSON();
    expect(omitted.fields?.some((f) => f.name === 'commands.stats.embed.topCommands')).toBe(false);

    const empty = formatStatsEmbed({ ...baseStats, top_commands: [] }, 7).toJSON();
    expect(empty.fields?.some((f) => f.name === 'commands.stats.embed.topCommands')).toBe(false);
  });
});
