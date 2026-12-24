/**
 * Pure UI copy & status summarization helpers for comment notification selection.
 */

export function summarizeSelection({
  totalComments = 0,
  postSummary = null,
  selectedStatuses = [],
} = {}) {
  const statuses = Array.isArray(selectedStatuses) ? selectedStatuses : [];
  const totalSelected = statuses.length;
  let alreadyMutedCount = 0;
  let alreadyActiveCount = 0;

  for (const status of statuses) {
    if (status === 'muted') alreadyMutedCount += 1;
    else if (status === 'active') alreadyActiveCount += 1;
  }

  const needsMuteCount = totalSelected - alreadyMutedCount;
  const allSelectedAlreadyMuted = totalSelected > 0 && alreadyMutedCount === totalSelected;

  const muteLabel = totalSelected === 0
    ? 'Mute Replies (0)'
    : (allSelectedAlreadyMuted ? `Re-mute Replies (${totalSelected})` : `Mute Replies (${totalSelected})`);

  const muteIsPrimary = totalSelected === 0 || !allSelectedAlreadyMuted;

  const muteTitle = totalSelected === 0
    ? 'Select one or more items above to mute reply notifications'
    : (allSelectedAlreadyMuted
        ? `All ${totalSelected} selected item(s) are already muted. Clicking re-applies mute on Reddit and keeps them muted.`
        : `Turns off reply notifications for the ${totalSelected} selected item(s)` +
          (alreadyMutedCount > 0 ? ` (${alreadyMutedCount} already muted will stay muted).` : '.'));

  const unmuteLabel = `Unmute Replies (${totalSelected})`;
  const unmuteTitle = totalSelected === 0
    ? 'Select one or more items above to turn reply notifications back on'
    : `Turns reply notifications back on for the ${totalSelected} selected item(s)` +
      (alreadyActiveCount > 0 ? ` (${alreadyActiveCount} already active will stay active).` : '.');

  let hintText;
  if (totalSelected === 0) {
    hintText = 'Select one or more items above to mute or unmute their reply notifications.';
  } else if (allSelectedAlreadyMuted) {
    hintText = `All ${totalSelected} selected are already muted. Re-mute keeps them muted (re-applies on Reddit); Unmute turns reply notifications back on.`;
  } else if (alreadyMutedCount > 0) {
    hintText = `Mute turns off reply notifications (${alreadyMutedCount} already muted will stay muted). Unmute turns reply notifications back on.`;
  } else {
    hintText = `Mute turns off reply notifications for the ${totalSelected} selected item${totalSelected === 1 ? '' : 's'}. Unmute turns them back on.`;
  }

  return {
    totalComments,
    postSummary,
    totalSelected,
    alreadyMutedCount,
    alreadyActiveCount,
    needsMuteCount,
    allSelectedAlreadyMuted,
    muteLabel,
    muteIsPrimary,
    muteTitle,
    unmuteLabel,
    unmuteTitle,
    hintText,
  };
}

export function formatCommentCountSummary(comments, getStatus) {
  const list = Array.isArray(comments) ? comments : [];
  const total = list.length;
  if (total === 0) return '0 comments by you';

  let active = 0;
  let muted = 0;
  let unknown = 0;
  let failed = 0;

  for (const comment of list) {
    const statusObj = typeof getStatus === 'function' ? getStatus(comment) : null;
    const cls = typeof statusObj === 'string' ? statusObj : statusObj?.cls;
    if (cls === 'active') active += 1;
    else if (cls === 'muted') muted += 1;
    else if (cls === 'failed') failed += 1;
    else unknown += 1;
  }

  const countLabel = `${total} comment${total === 1 ? '' : 's'}`;
  if (muted === total) {
    return `${countLabel} • all ${total} muted`;
  }
  if (active === total) {
    return `${countLabel} • ${total === 1 ? 'active' : `all ${total} active`}`;
  }

  const parts = [];
  if (active > 0) parts.push(`${active} active`);
  if (muted > 0) parts.push(`${muted} muted`);
  if (unknown > 0) parts.push(`${unknown} unknown`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.length > 0 ? `${countLabel} • ${parts.join(', ')}` : countLabel;
}
