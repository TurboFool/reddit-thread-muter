import { isRedditPostUrl } from './lib/url-parser.js';
import {
  summarizeSelection,
  formatCommentCountSummary,
} from './lib/selection-summary.js';

const state = {
  activeTabId: null,
  activeTabUrl: '',
  auth: null,
  settings: {
    showFloatingButton: true,
    enhanceNotificationsPage: true,
    hideMutedInNotifications: true,
    requestDelayMs: 350,
  },
  mutedPosts: {},
  post: null,
  comments: [],
  historyScan: null,
  selectedIds: new Set(),
  resultMap: new Map(),
  failedIds: [],
  lastFailedEnabled: false,
  busy: false,
};

const els = {
  authBadge: document.getElementById('auth-badge'),
  tabCurrent: document.getElementById('tab-current'),
  tabMuted: document.getElementById('tab-muted'),
  mutedCount: document.getElementById('muted-count'),
  panelCurrent: document.getElementById('panel-current'),
  panelMuted: document.getElementById('panel-muted'),
  scanForm: document.getElementById('scan-form'),
  postInput: document.getElementById('post-input'),
  scanBtn: document.getElementById('scan-btn'),
  statusBanner: document.getElementById('status-banner'),
  progressWrap: document.getElementById('progress-wrap'),
  progressFill: document.getElementById('progress-fill'),
  progressLabel: document.getElementById('progress-label'),
  emptyState: document.getElementById('empty-state'),
  postSection: document.getElementById('post-section'),
  postTitle: document.getElementById('post-title'),
  postSub: document.getElementById('post-sub'),
  postStats: document.getElementById('post-stats'),
  historyNote: document.getElementById('history-note'),
  postSelfWrap: document.getElementById('post-self-wrap'),
  postSelfCheck: document.getElementById('post-self-check'),
  commentCount: document.getElementById('comment-count'),
  selectUnmutedBtn: document.getElementById('select-unmuted-btn'),
  selectAllBtn: document.getElementById('select-all-btn'),
  deselectAllBtn: document.getElementById('deselect-all-btn'),
  commentList: document.getElementById('comment-list'),
  hideInInboxCheck: document.getElementById('hide-in-inbox-check'),
  turnOffBtn: document.getElementById('turn-off-btn'),
  turnOnBtn: document.getElementById('turn-on-btn'),
  actionHint: document.getElementById('action-hint'),
  retryFailedBtn: document.getElementById('retry-failed-btn'),
  mutedEmpty: document.getElementById('muted-empty'),
  mutedList: document.getElementById('muted-list'),
  settingFloating: document.getElementById('setting-floating'),
  settingEnhance: document.getElementById('setting-enhance'),
};

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'className') node.className = value;
      else if (key === 'textContent') node.textContent = value;
      else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'checked' || key === 'disabled') {
        node[key] = Boolean(value);
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  if (Array.isArray(children)) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' || typeof child === 'number'
        ? document.createTextNode(String(child))
        : child);
    }
  }
  return node;
}

function sendMsg(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response || { ok: false, error: 'Empty background response.' });
    });
  });
}

function formatRelativeTime(createdUtc) {
  if (typeof createdUtc !== 'number' || !Number.isFinite(createdUtc)) return '';
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - createdUtc);
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d ago`;
  return new Date(createdUtc * 1000).toLocaleDateString();
}

function formatSavedDate(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function setBanner(text, kind = 'info') {
  if (!text) {
    els.statusBanner.className = 'banner hidden';
    els.statusBanner.textContent = '';
    return;
  }
  els.statusBanner.textContent = text;
  els.statusBanner.className = `banner${kind === 'error' ? ' error' : kind === 'success' ? ' success' : ''}`;
}

function setProgress(pct, label) {
  if (!label) {
    els.progressWrap.classList.add('hidden');
    els.progressFill.style.width = '0%';
    els.progressLabel.textContent = '';
    return;
  }
  els.progressWrap.classList.remove('hidden');
  els.progressFill.style.width = `${Math.max(4, Math.min(100, pct))}%`;
  els.progressLabel.textContent = label;
}

function setBusy(busy) {
  state.busy = busy;
  els.scanBtn.disabled = busy;
  els.postInput.disabled = busy;
  updateActionButtons();
}

function renderAuthBadge() {
  if (!state.auth) {
    els.authBadge.textContent = 'Checking…';
    els.authBadge.className = 'auth-badge';
    return;
  }
  if (state.auth.loggedIn && state.auth.username) {
    els.authBadge.textContent = `u/${state.auth.username}`;
    els.authBadge.className = 'auth-badge logged-in';
    els.authBadge.title = state.auth.hasModhash ? 'Signed in and ready' : 'Signed in (no modhash detected)';
  } else {
    els.authBadge.textContent = 'Sign in needed';
    els.authBadge.className = 'auth-badge logged-out';
    els.authBadge.title = 'Open reddit.com and sign in first';
  }
}

function getCommentStatus(comment) {
  const res = state.resultMap.get(comment.fullname);
  if (res) {
    if (!res.ok) return { cls: 'failed', label: 'Failed', title: res.error || 'Request failed' };
    return res.enabled
      ? { cls: 'active', label: 'Active', title: 'Reply notifications enabled' }
      : { cls: 'muted', label: 'Muted', title: 'Reply notifications disabled' };
  }
  const saved = state.post ? state.mutedPosts[state.post.postId] : null;
  if (saved && Array.isArray(saved.mutedFullnames) && saved.mutedFullnames.includes(comment.fullname)) {
    return { cls: 'muted', label: 'Muted', title: 'Previously muted by this extension' };
  }
  if (comment.sendReplies === false) return { cls: 'muted', label: 'Muted', title: 'Reply notifications disabled' };
  if (comment.sendReplies === true) return { cls: 'active', label: 'Active', title: 'Reply notifications enabled' };
  return { cls: 'unknown', label: 'Unknown', title: 'Status not exposed by Reddit listing' };
}

function getPostSelfStatus() {
  if (!state.post) return 'unknown';
  const res = state.resultMap.get(state.post.fullname);
  if (res) {
    if (!res.ok) return 'failed';
    return res.enabled ? 'active' : 'muted';
  }
  const saved = state.mutedPosts[state.post.postId];
  if (saved?.postMuted) return 'muted';
  if (state.post.sendReplies === false) return 'muted';
  if (state.post.sendReplies === true) return 'active';
  return 'unknown';
}

function getSelectedStatuses() {
  const statuses = [];
  if (state.post?.isPostAuthor && els.postSelfCheck.checked) {
    statuses.push(getPostSelfStatus());
  }
  for (const comment of state.comments) {
    if (state.selectedIds.has(comment.fullname)) {
      statuses.push(getCommentStatus(comment).cls);
    }
  }
  return statuses;
}

function updateActionButtons() {
  const selectedStatuses = getSelectedStatuses();
  const summary = summarizeSelection({
    totalComments: state.comments.length,
    postSummary: state.post?.isPostAuthor ? getPostSelfStatus() : null,
    selectedStatuses,
  });

  els.turnOffBtn.textContent = summary.muteLabel;
  els.turnOffBtn.title = summary.muteTitle;
  els.turnOffBtn.classList.toggle('btn-primary', summary.muteIsPrimary);
  els.turnOffBtn.classList.toggle('btn-secondary', !summary.muteIsPrimary);
  els.turnOffBtn.disabled = state.busy || !state.post || summary.totalSelected === 0;

  els.turnOnBtn.textContent = summary.unmuteLabel;
  els.turnOnBtn.title = summary.unmuteTitle;
  els.turnOnBtn.disabled = state.busy || !state.post || summary.totalSelected === 0;

  els.actionHint.textContent = state.post ? summary.hintText : '';

  if (state.failedIds.length > 0) {
    els.retryFailedBtn.classList.remove('hidden');
    els.retryFailedBtn.textContent = `Retry Failed (${state.failedIds.length})`;
    els.retryFailedBtn.disabled = state.busy;
  } else {
    els.retryFailedBtn.classList.add('hidden');
  }
}

function renderPostView() {
  if (!state.post) {
    els.emptyState.classList.remove('hidden');
    els.postSection.classList.add('hidden');
    return;
  }

  els.emptyState.classList.add('hidden');
  els.postSection.classList.remove('hidden');

  els.postTitle.textContent = state.post.title;
  els.postTitle.href = state.post.permalink || `https://www.reddit.com/comments/${state.post.postId}/`;
  els.postSub.textContent = state.post.subreddit ? `r/${state.post.subreddit}` : `Post ${state.post.postId}`;
  els.postStats.textContent = `${state.post.numComments || 0} total comments`;

  const notes = [];
  if (state.historyScan?.error) {
    notes.push(`History scan skipped: ${state.historyScan.error}. Showing thread + visible comments.`);
  } else if (state.historyScan?.hitPageLimit) {
    notes.push(`Checked the first ${state.historyScan.pagesScanned} pages of your comment history; older replies may be missed.`);
  }
  if (notes.length > 0) {
    els.historyNote.textContent = notes.join(' ');
    els.historyNote.classList.remove('hidden');
  } else {
    els.historyNote.classList.add('hidden');
  }

  if (state.post.isPostAuthor) {
    els.postSelfWrap.classList.remove('hidden');
  } else {
    els.postSelfWrap.classList.add('hidden');
  }

  els.commentCount.textContent = formatCommentCountSummary(state.comments, getCommentStatus);
  const mutedComments = state.comments.filter((c) => getCommentStatus(c).cls === 'muted').length;
  const unmutedComments = state.comments.length - mutedComments;
  els.selectUnmutedBtn.classList.toggle('hidden', !(mutedComments > 0 && unmutedComments > 0));
  els.commentList.textContent = '';

  if (state.comments.length === 0) {
    els.commentList.appendChild(
      el('div', {
        className: 'empty-state',
        textContent: state.post.isPostAuthor
          ? 'No comments by you found here, but you can mute the post itself above.'
          : 'No comments by you were found on this post.',
      }),
    );
  } else {
    for (const comment of state.comments) {
      const status = getCommentStatus(comment);
      const timeStr = formatRelativeTime(comment.createdUtc);
      const item = el('div', { className: 'comment-item' }, [
        el('input', {
          type: 'checkbox',
          checked: state.selectedIds.has(comment.fullname),
          disabled: state.busy,
          onChange: (e) => {
            if (e.target.checked) state.selectedIds.add(comment.fullname);
            else state.selectedIds.delete(comment.fullname);
            updateActionButtons();
          },
        }),
        el('div', { className: 'comment-main' }, [
          el('div', {
            className: 'comment-snippet',
            textContent: comment.snippet || '(No comment preview available)',
          }),
          el('div', { className: 'comment-meta' }, [
            el('span', { className: `badge ${status.cls}`, title: status.title, textContent: status.label }),
            timeStr ? el('span', { textContent: timeStr }) : null,
            comment.score !== null ? el('span', { textContent: `${comment.score} pts` }) : null,
            comment.permalink
              ? el('a', {
                  className: 'comment-link',
                  href: comment.permalink,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  textContent: 'Open',
                })
              : null,
          ]),
        ]),
      ]);
      els.commentList.appendChild(item);
    }
  }

  updateActionButtons();
}

function renderMutedTab() {
  const entries = Object.values(state.mutedPosts).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  els.mutedCount.textContent = String(entries.length);
  els.mutedList.textContent = '';

  if (entries.length === 0) {
    els.mutedEmpty.classList.remove('hidden');
    return;
  }
  els.mutedEmpty.classList.add('hidden');

  for (const record of entries) {
    const mutedCount = Array.isArray(record.mutedFullnames) ? record.mutedFullnames.length : 0;
    const hideChecked = record.hideInNotifications !== false;
    const summaryParts = [];
    if (record.subreddit) summaryParts.push(`r/${record.subreddit}`);
    summaryParts.push(`${mutedCount} comment${mutedCount === 1 ? '' : 's'} muted`);
    if (record.postMuted) summaryParts.push('post muted');
    if (record.lastMutedAt) summaryParts.push(formatSavedDate(record.lastMutedAt));

    const card = el('div', { className: 'muted-card' }, [
      el('a', {
        className: 'muted-card-title',
        href: record.permalink || `https://www.reddit.com/comments/${record.postId}/`,
        target: '_blank',
        rel: 'noopener noreferrer',
        textContent: record.title || `Post ${record.postId}`,
      }),
      el('div', { className: 'muted-card-meta' }, [
        el('span', { textContent: summaryParts.join(' • ') }),
      ]),
      el('label', { className: 'toggle-row' }, [
        el('input', {
          type: 'checkbox',
          checked: hideChecked,
          onChange: async (e) => {
            const res = await sendMsg({
              type: 'RPM_UPDATE_MUTED_POST',
              postId: record.postId,
              patch: { hideInNotifications: e.target.checked },
            });
            if (res.ok && res.mutedPosts) {
              state.mutedPosts = res.mutedPosts;
              renderMutedTab();
            }
          },
        }),
        el('span', { textContent: 'Hide notifications in Inbox' }),
      ]),
      el('div', { className: 'muted-card-actions' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-primary',
          textContent: 'Re-scan & Mute',
          onClick: async () => {
            switchTab('current');
            els.postInput.value = record.permalink || record.postId;
            await runScan(els.postInput.value);
            if (!state.post) return;
            const unmutedIds = state.comments
              .filter((c) => getCommentStatus(c).cls !== 'muted')
              .map((c) => c.fullname);
            if (state.post.isPostAuthor && getPostSelfStatus() !== 'muted') {
              unmutedIds.unshift(state.post.fullname);
            }
            if (unmutedIds.length > 0) {
              await runMutate(false, unmutedIds);
            } else {
              setBanner(
                `All ${state.comments.length} comment(s) on this post are already muted — nothing new to mute.`,
                'success',
              );
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary',
          textContent: 'Unmute All',
          disabled: mutedCount === 0 && !record.postMuted,
          onClick: async () => {
            const targets = [...(record.mutedFullnames || [])];
            if (record.postMuted) targets.unshift(record.fullname || `t3_${record.postId}`);
            if (targets.length === 0) return;
            switchTab('current');
            setBusy(true);
            setBanner('');
            setProgress(8, `Unmuting replies 0 / ${targets.length}…`);
            const res = await sendMsg({
              type: 'RPM_SET_NOTIFICATIONS',
              post: record,
              fullnames: targets,
              enabled: true,
              hideInNotifications: false,
              tabId: state.activeTabId,
              requestId: `unmute-${Date.now()}`,
            });
            setBusy(false);
            setProgress(0, '');
            if (res.ok) {
              state.mutedPosts = res.mutedPosts || state.mutedPosts;
              renderMutedTab();
              setBanner(
                `Unmuted (re-enabled) reply notifications for ${res.batch.succeeded} item(s).`,
                res.batch.failed > 0 ? 'error' : 'success',
              );
            } else {
              setBanner(res.error || 'Could not unmute post.', 'error');
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary',
          textContent: 'Remove',
          onClick: async () => {
            const res = await sendMsg({ type: 'RPM_REMOVE_MUTED_POST', postId: record.postId });
            if (res.ok && res.mutedPosts) {
              state.mutedPosts = res.mutedPosts;
              renderMutedTab();
            }
          },
        }),
      ]),
    ]);
    els.mutedList.appendChild(card);
  }
}

function switchTab(name) {
  const isCurrent = name === 'current';
  els.tabCurrent.classList.toggle('active', isCurrent);
  els.tabCurrent.setAttribute('aria-selected', String(isCurrent));
  els.tabMuted.classList.toggle('active', !isCurrent);
  els.tabMuted.setAttribute('aria-selected', String(!isCurrent));
  els.panelCurrent.classList.toggle('active', isCurrent);
  els.panelMuted.classList.toggle('active', !isCurrent);
}

async function runScan(rawInput) {
  const input = String(rawInput || '').trim();
  if (!input) {
    setBanner('Paste a Reddit post URL, share link, or post ID first.', 'error');
    return;
  }

  setBusy(true);
  setBanner('');
  setProgress(12, 'Scanning post comment tree…');
  state.failedIds = [];
  state.resultMap.clear();

  const response = await sendMsg({
    type: 'RPM_SCAN_POST',
    input,
    tabId: state.activeTabId,
    requestId: `popup-scan-${Date.now()}`,
  });

  setBusy(false);
  setProgress(0, '');

  if (response.auth) {
    state.auth = response.auth;
    renderAuthBadge();
  }

  if (!response.ok) {
    state.post = null;
    state.comments = [];
    state.historyScan = null;
    renderPostView();
    setBanner(response.error || 'Failed to scan this post.', 'error');
    return;
  }

  state.post = response.post;
  state.comments = response.comments || [];
  state.historyScan = response.historyScan || null;
  if (response.savedRecord) {
    state.mutedPosts[response.post.postId] = response.savedRecord;
    els.hideInInboxCheck.checked = response.savedRecord.hideInNotifications !== false;
  } else {
    els.hideInInboxCheck.checked = true;
  }

  state.selectedIds = new Set();
  for (const comment of state.comments) {
    const status = getCommentStatus(comment);
    if (status.cls !== 'muted') {
      state.selectedIds.add(comment.fullname);
    }
  }
  if (state.selectedIds.size === 0 && state.comments.length > 0) {
    state.comments.forEach((c) => state.selectedIds.add(c.fullname));
  }

  els.postSelfCheck.checked = Boolean(state.post.isPostAuthor && state.post.sendReplies !== false);
  renderPostView();
  renderMutedTab();
}

async function runMutate(enabled, overrideIds = null) {
  if (!state.post) return;
  let targets = overrideIds ? [...overrideIds] : Array.from(state.selectedIds);
  if (!overrideIds && state.post.isPostAuthor && els.postSelfCheck.checked) {
    targets.unshift(state.post.fullname);
  }
  targets = Array.from(new Set(targets));
  if (targets.length === 0) {
    setBanner('Select at least one comment or the post itself.', 'error');
    return;
  }

  setBusy(true);
  setBanner('');
  setProgress(5, `${enabled ? 'Unmuting' : 'Muting'} replies 0 / ${targets.length}…`);

  const response = await sendMsg({
    type: 'RPM_SET_NOTIFICATIONS',
    post: state.post,
    fullnames: targets,
    enabled,
    hideInNotifications: els.hideInInboxCheck.checked,
    tabId: state.activeTabId,
    requestId: `popup-mut-${Date.now()}`,
  });

  setBusy(false);
  setProgress(0, '');

  if (!response.ok) {
    setBanner(response.error || 'Could not update reply notifications.', 'error');
    return;
  }

  if (response.mutedPosts) {
    state.mutedPosts = response.mutedPosts;
  }

  const batch = response.batch;
  state.failedIds = [];
  state.lastFailedEnabled = enabled;

  for (const result of batch.results) {
    state.resultMap.set(result.fullname, { ok: result.ok, enabled, error: result.error });
    if (result.ok) {
      const comment = state.comments.find((c) => c.fullname === result.fullname);
      if (comment) comment.sendReplies = enabled;
      if (result.fullname === state.post.fullname) state.post.sendReplies = enabled;
    } else {
      state.failedIds.push(result.fullname);
    }
  }

  renderPostView();
  renderMutedTab();

  if (batch.failed > 0) {
    setBanner(
      `${enabled ? 'Unmuted' : 'Muted'} reply notifications for ${batch.succeeded} item(s); ${batch.failed} failed. You can retry the failed items below.`,
      'error',
    );
  } else {
    setBanner(
      `${enabled ? 'Unmuted (re-enabled)' : 'Muted'} reply notifications for ${batch.succeeded} item(s).`,
      'success',
    );
  }
}

async function init() {
  // Bind static UI listeners
  els.tabCurrent.addEventListener('click', () => switchTab('current'));
  els.tabMuted.addEventListener('click', () => switchTab('muted'));
  els.scanForm.addEventListener('submit', (e) => {
    e.preventDefault();
    runScan(els.postInput.value);
  });
  els.selectUnmutedBtn.addEventListener('click', () => {
    state.selectedIds = new Set(
      state.comments
        .filter((c) => getCommentStatus(c).cls !== 'muted')
        .map((c) => c.fullname),
    );
    renderPostView();
  });
  els.selectAllBtn.addEventListener('click', () => {
    state.comments.forEach((c) => state.selectedIds.add(c.fullname));
    renderPostView();
  });
  els.deselectAllBtn.addEventListener('click', () => {
    state.selectedIds.clear();
    renderPostView();
  });
  els.postSelfCheck.addEventListener('change', updateActionButtons);
  els.turnOffBtn.addEventListener('click', () => runMutate(false));
  els.turnOnBtn.addEventListener('click', () => runMutate(true));
  els.retryFailedBtn.addEventListener('click', () => runMutate(state.lastFailedEnabled, state.failedIds));

  els.settingFloating.addEventListener('change', async () => {
    const res = await sendMsg({
      type: 'RPM_UPDATE_SETTINGS',
      settings: { showFloatingButton: els.settingFloating.checked },
    });
    if (res.ok) state.settings = res.settings;
  });

  els.settingEnhance.addEventListener('change', async () => {
    const res = await sendMsg({
      type: 'RPM_UPDATE_SETTINGS',
      settings: {
        enhanceNotificationsPage: els.settingEnhance.checked,
        hideMutedInNotifications: els.settingEnhance.checked,
      },
    });
    if (res.ok) state.settings = res.settings;
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'RPM_PROGRESS') return;
    if (msg.stage === 'scan') {
      if (msg.phase === 'history') {
        setProgress(
          Math.min(92, 25 + (msg.pagesScanned || 0) * 10),
          `Scanning history page ${msg.pagesScanned || 1}/${msg.maxPages || 10} (${msg.foundInHistory || 0} found)…`,
        );
      } else {
        setProgress(18, msg.message || 'Scanning post comment tree…');
      }
    } else if (msg.stage === 'mutate' && msg.total > 0) {
      setProgress(
        Math.round((msg.completed / msg.total) * 100),
        `${msg.enabled ? 'Unmuting' : 'Muting'} replies ${msg.completed}/${msg.total}…`,
      );
    }
  });

  // Load saved state + active tab + auth
  const [stateRes, tabs] = await Promise.all([
    sendMsg({ type: 'RPM_GET_STATE' }),
    chrome.tabs.query({ active: true, currentWindow: true }),
  ]);

  if (stateRes.ok) {
    state.settings = { ...state.settings, ...(stateRes.settings || {}) };
    state.mutedPosts = stateRes.mutedPosts || {};
    els.settingFloating.checked = Boolean(state.settings.showFloatingButton);
    els.settingEnhance.checked = Boolean(state.settings.enhanceNotificationsPage);
    renderMutedTab();
  }

  const activeTab = tabs && tabs[0];
  if (activeTab) {
    state.activeTabId = activeTab.id ?? null;
    state.activeTabUrl = activeTab.url || '';
  }

  const authRes = await sendMsg({ type: 'RPM_GET_AUTH', tabId: state.activeTabId });
  if (authRes.ok && authRes.auth) {
    state.auth = authRes.auth;
  } else {
    state.auth = { loggedIn: false, username: null, hasModhash: false };
  }
  renderAuthBadge();

  if (state.activeTabUrl && isRedditPostUrl(state.activeTabUrl)) {
    els.postInput.value = state.activeTabUrl;
    await runScan(state.activeTabUrl);
  }
}

init();
