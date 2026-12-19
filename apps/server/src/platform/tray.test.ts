import type { MenuItem } from 'systray2';
import { describe, expect, it } from 'vitest';
import { changedItems } from './tray.js';

const item = (title: string, enabled = true, hidden = false): MenuItem => ({
  title,
  tooltip: '',
  enabled,
  hidden,
});

describe('changedItems', () => {
  it('lists only items whose text, enabled or hidden state changed', () => {
    const shown = [item('Backup drive not found', false), item('Waiting', false), item('Pause', false)];
    const next = [item('Running', false), item('', false, true), item('Pause', true)];
    expect(changedItems(shown, next)).toEqual([0, 1, 2]);
    expect(changedItems(next, next)).toEqual([]);
  });

  it('treats an unknown (empty) shown menu as all changed', () => {
    expect(changedItems([], [item('a'), item('b')])).toEqual([0, 1]);
  });

  it('ignores the internal id systray2 adds to items it has seen', () => {
    const seen = { ...item('a'), __id: 7 } as MenuItem;
    expect(changedItems([seen], [item('a')])).toEqual([]);
  });
});
