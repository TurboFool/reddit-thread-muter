import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  summarizeSelection,
  formatCommentCountSummary,
} from '../src/lib/selection-summary.js';

describe('summarizeSelection', () => {
  it('handles zero selected items', () => {
    const summary = summarizeSelection({ totalComments: 10, selectedStatuses: [] });
    assert.equal(summary.totalSelected, 0);
    assert.equal(summary.alreadyMutedCount, 0);
    assert.equal(summary.allSelectedAlreadyMuted, false);
    assert.equal(summary.muteLabel, 'Mute Replies (0)');
    assert.equal(summary.unmuteLabel, 'Unmute Replies (0)');
    assert.equal(summary.muteIsPrimary, true);
    assert.match(summary.hintText, /Select one or more items/i);
  });

  it('demotes mute button to secondary and says Re-mute when all selected are already muted', () => {
    const statuses = Array.from({ length: 73 }, () => 'muted');
    const summary = summarizeSelection({ totalComments: 73, selectedStatuses: statuses });
    assert.equal(summary.totalSelected, 73);
    assert.equal(summary.alreadyMutedCount, 73);
    assert.equal(summary.needsMuteCount, 0);
    assert.equal(summary.allSelectedAlreadyMuted, true);
    assert.equal(summary.muteLabel, 'Re-mute Replies (73)');
    assert.equal(summary.muteIsPrimary, false);
    assert.equal(summary.unmuteLabel, 'Unmute Replies (73)');
    assert.match(summary.hintText, /All 73 selected are already muted/i);
    assert.match(summary.hintText, /Re-mute keeps them muted/i);
    assert.match(summary.hintText, /Unmute turns reply notifications back on/i);
    assert.match(summary.muteTitle, /already muted/i);
  });

  it('explains already-muted impact when selection mixes muted and unmuted items', () => {
    const summary = summarizeSelection({
      totalComments: 4,
      selectedStatuses: ['active', 'muted', 'unknown', 'muted'],
    });
    assert.equal(summary.totalSelected, 4);
    assert.equal(summary.alreadyMutedCount, 2);
    assert.equal(summary.alreadyActiveCount, 1);
    assert.equal(summary.needsMuteCount, 2);
    assert.equal(summary.allSelectedAlreadyMuted, false);
    assert.equal(summary.muteLabel, 'Mute Replies (4)');
    assert.equal(summary.muteIsPrimary, true);
    assert.equal(summary.unmuteLabel, 'Unmute Replies (4)');
    assert.match(summary.hintText, /2 already muted will stay muted/i);
    assert.match(summary.unmuteTitle, /1 already active will stay active/i);
  });

  it('handles selection with no already-muted items', () => {
    const summary = summarizeSelection({
      totalComments: 3,
      selectedStatuses: ['active', 'active', 'unknown'],
    });
    assert.equal(summary.totalSelected, 3);
    assert.equal(summary.alreadyMutedCount, 0);
    assert.equal(summary.allSelectedAlreadyMuted, false);
    assert.equal(summary.muteLabel, 'Mute Replies (3)');
    assert.equal(summary.muteIsPrimary, true);
    assert.match(summary.hintText, /Mute turns off reply notifications for the 3 selected items/i);
  });
});

describe('formatCommentCountSummary', () => {
  it('formats zero, all muted, all active, and mixed summaries', () => {
    assert.equal(formatCommentCountSummary([], () => ({ cls: 'muted' })), '0 comments by you');

    const muted73 = Array.from({ length: 73 }, (_, i) => ({ id: i, s: 'muted' }));
    assert.equal(formatCommentCountSummary(muted73, (c) => ({ cls: c.s })), '73 comments • all 73 muted');

    const active12 = Array.from({ length: 12 }, (_, i) => ({ id: i, s: 'active' }));
    assert.equal(formatCommentCountSummary(active12, (c) => ({ cls: c.s })), '12 comments • all 12 active');

    const mixed = [
      { s: 'active' },
      { s: 'active' },
      { s: 'muted' },
      { s: 'unknown' },
    ];
    assert.equal(
      formatCommentCountSummary(mixed, (c) => ({ cls: c.s })),
      '4 comments • 2 active, 1 muted, 1 unknown',
    );
  });
});
