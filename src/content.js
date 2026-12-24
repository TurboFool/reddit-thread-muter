(function () {
  'use strict';

  if (window.__RPM_CONTENT_LOADED__) return;
  window.__RPM_CONTENT_LOADED__ = true;

  const POST_URL_RE = /^\/(?:(?:r|u|user)\/[^/]+\/)?comments\/([a-z0-9]{5,10})(?:\/|$)/i;
  const GALLERY_URL_RE = /^\/gallery\/([a-z0-9]{5,10})(?:\/|$)/i;
  const HREF_POST_ID_RE = /(?:\/(?:r|u|user)\/[^/]+)?\/comments\/([a-z0-9]{5,10})(?:\/|$)/i;
  const NOTIFICATIONS_PATH_RE = /^\/(?:notifications(?:\/|$)|message\/(?:inbox|unread|comments|selfreply|mentions|messages)(?:\/|$))/i;

  const DEFAULT_SETTINGS = {
    showFloatingButton: true,
    enhanceNotificationsPage: true,
    hideMutedInNotifications: true,
    requestDelayMs: 350,
  };

  const state = {
    settings: { ...DEFAULT_SETTINGS },
    mutedPosts: {},
    lastHref: window.location.href,
    drawerOpen: false,
    scanning: false,
    mutating: false,
    currentPostId: null,
    scanData: null,
    selectedIds: new Set(),
    includePostSelf: false,
    hideInNotifications: true,
    statusMessage: '',
    statusError: false,
    progressText: '',
    progressPct: 0,
    resultMap: new Map(),
    showHiddenNotifications: false,
    bannerDismissed: false,
  };

  let floatingHost = null;
  let shadowRoot = null;
  let inboxBannerHost = null;
  let inboxBannerShadow = null;
  let enhanceTimer = null;
  let toastTimer = null;
  const processedAnchors = new WeakSet();

  // ---- Safe DOM helpers (no innerHTML with external text) ----

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'className') {
          node.className = value;
        } else if (key === 'textContent') {
          node.textContent = value;
        } else if (key === 'style' && typeof value === 'object') {
          Object.assign(node.style, value);
        } else if (key.startsWith('on') && typeof value === 'function') {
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
        if (typeof child === 'string' || typeof child === 'number') {
          node.appendChild(document.createTextNode(String(child)));
        } else {
          node.appendChild(child);
        }
      }
    } else if (typeof children === 'string' || typeof children === 'number') {
      node.appendChild(document.createTextNode(String(children)));
    } else if (children) {
      node.appendChild(children);
    }
    return node;
  }

  function createBellSlashIcon(size) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.1');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');

    const paths = [
      'M13.73 21a2 2 0 0 1-3.46 0',
      'M18.63 13A17.89 17.89 0 0 1 18 8',
      'M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14',
      'M18 8a6 6 0 0 0-9.33-5',
    ];
    for (const d of paths) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', '2');
    line.setAttribute('y1', '2');
    line.setAttribute('x2', '22');
    line.setAttribute('y2', '22');
    svg.appendChild(line);
    return svg;
  }

  function showToast(text, isError) {
    let toast = document.getElementById('rpm-toast');
    if (!toast) {
      toast = el('div', { id: 'rpm-toast', role: 'status' });
      document.body.appendChild(toast);
    }
    toast.textContent = text;
    toast.classList.toggle('rpm-toast-error', Boolean(isError));
    toast.classList.add('rpm-toast-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('rpm-toast-visible');
    }, 3600);
  }

  function extractPostIdFromPathname(pathname) {
    const match = pathname.match(POST_URL_RE) || pathname.match(GALLERY_URL_RE);
    return match ? match[1].toLowerCase() : null;
  }

  function extractPostIdFromHref(href) {
    if (!href || typeof href !== 'string') return null;
    try {
      const parsed = new URL(href, window.location.origin);
      if (!/(?:^|\.)reddit\.com$/i.test(parsed.hostname)) return null;
      const match = parsed.pathname.match(HREF_POST_ID_RE) || parsed.pathname.match(GALLERY_URL_RE);
      return match ? match[1].toLowerCase() : null;
    } catch {
      return null;
    }
  }

  function isNotificationsPage() {
    return NOTIFICATIONS_PATH_RE.test(window.location.pathname);
  }

  function isPostMutedRecord(record) {
    if (!record) return false;
    return Boolean(record.postMuted || (Array.isArray(record.mutedFullnames) && record.mutedFullnames.length > 0));
  }

  function isPostHiddenInNotifications(postId) {
    const record = state.mutedPosts[String(postId || '').toLowerCase()];
    if (!record) return false;
    return record.hideInNotifications !== false && isPostMutedRecord(record);
  }

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(response || { ok: false, error: 'Empty response from extension background.' });
        });
      } catch (err) {
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  // ---- Deep Shadow DOM helpers ----

  function querySelectorAllDeep(selector, root = document, results = []) {
    try {
      const matched = root.querySelectorAll(selector);
      for (const node of matched) {
        results.push(node);
      }
    } catch {
      // Ignore invalid selector contexts
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let current = walker.nextNode();
    while (current) {
      if (
        current.id !== 'rpm-floating-host' &&
        current.id !== 'rpm-inbox-banner-host' &&
        current.shadowRoot
      ) {
        querySelectorAllDeep(selector, current.shadowRoot, results);
      }
      current = walker.nextNode();
    }
    return results;
  }

  function collectOwnCommentSnippet(container, isShreddit) {
    if (isShreddit) {
      const slotNode = container.querySelector('[slot="comment"]') || container.querySelector('.md');
      if (slotNode && slotNode.textContent) {
        return slotNode.textContent.replace(/\s+/g, ' ').trim().slice(0, 180);
      }
      return '';
    }
    const mdNode = container.querySelector(':scope > .entry .usertext-body .md');
    if (mdNode && mdNode.textContent) {
      return mdNode.textContent.replace(/\s+/g, ' ').trim().slice(0, 180);
    }
    return '';
  }

  function collectDomComments(targetUsername) {
    if (!targetUsername) return [];
    const targetLower = targetUsername.toLowerCase();
    const collected = [];
    const seen = new Set();

    // Modern Shreddit web components (including Shadow DOM)
    const shredditComments = querySelectorAllDeep('shreddit-comment');
    for (const node of shredditComments) {
      const author = node.getAttribute('author') || '';
      if (!author || author.toLowerCase() !== targetLower) continue;
      const fullname = (node.getAttribute('thingid') || node.getAttribute('id') || '').toLowerCase();
      if (!fullname.startsWith('t1_') || seen.has(fullname)) continue;
      seen.add(fullname);

      const permalink = node.getAttribute('permalink') || null;
      const createdAttr = node.getAttribute('created');
      const createdUtc = createdAttr ? Math.floor(Date.parse(createdAttr) / 1000) : null;
      const scoreAttr = node.getAttribute('score');
      const score = scoreAttr !== null && scoreAttr !== '' && Number.isFinite(Number(scoreAttr))
        ? Number(scoreAttr)
        : null;

      collected.push({
        id: fullname.slice(3),
        fullname,
        author,
        body: collectOwnCommentSnippet(node, true),
        permalink: permalink ? new URL(permalink, window.location.origin).href : null,
        createdUtc: Number.isFinite(createdUtc) ? createdUtc : null,
        score,
        source: 'dom',
      });
    }

    // Old Reddit comments
    const oldComments = document.querySelectorAll('.thing.comment[data-author][data-fullname]');
    for (const node of oldComments) {
      const author = node.getAttribute('data-author') || '';
      if (!author || author.toLowerCase() !== targetLower) continue;
      const fullname = (node.getAttribute('data-fullname') || '').toLowerCase();
      if (!fullname.startsWith('t1_') || seen.has(fullname)) continue;
      seen.add(fullname);

      const permalinkEl = node.querySelector(':scope > .entry a.bylink[href*="/comments/"]');
      const timeEl = node.querySelector(':scope > .entry time[datetime]');
      const createdUtc = timeEl ? Math.floor(Date.parse(timeEl.getAttribute('datetime') || '') / 1000) : null;
      const scoreEl = node.querySelector(':scope > .entry .score.unvoted');
      const scoreParsed = scoreEl ? parseInt(scoreEl.getAttribute('title') || scoreEl.textContent || '', 10) : NaN;

      collected.push({
        id: fullname.slice(3),
        fullname,
        author,
        body: collectOwnCommentSnippet(node, false),
        permalink: permalinkEl ? permalinkEl.href : null,
        createdUtc: Number.isFinite(createdUtc) ? createdUtc : null,
        score: Number.isFinite(scoreParsed) ? scoreParsed : null,
        source: 'dom',
      });
    }

    return collected;
  }

  // ---- Same-origin Proxy Fetch for Background Service Worker ----

  async function handleProxyFetch(message) {
    const path = message.path;
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) {
      return {
        ok: false,
        status: 400,
        statusText: 'Blocked non-relative path',
        url: window.location.origin,
        text: '',
        headers: {},
      };
    }

    const fullUrl = `${window.location.origin}${path}`;
    const response = await fetch(fullUrl, {
      method: message.method || 'GET',
      headers: message.headers || {},
      body: message.body,
      credentials: 'include',
      redirect: 'follow',
    });

    const text = await response.text();
    const headers = {};
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      url: response.url || fullUrl,
      text,
      headers,
    };
  }

  // ---- Floating Pill & Inline Drawer (Shadow DOM) ----

  const SHADOW_CSS = `
    :host {
      all: initial;
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 2147483640;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      color: #f3f5f8;
    }
    * { box-sizing: border-box; }
    .rpm-wrap {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 10px;
    }
    .rpm-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 9px 14px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: #171c25;
      color: #f8fafc;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
      transition: transform 0.15s ease, background 0.15s ease, border-color 0.15s ease;
    }
    .rpm-pill:hover {
      background: #1f2633;
      border-color: rgba(255, 69, 0, 0.7);
      transform: translateY(-1px);
    }
    .rpm-pill.muted {
      border-color: rgba(16, 185, 129, 0.65);
    }
    .rpm-pill-icon {
      display: inline-flex;
      color: #ff5722;
    }
    .rpm-pill.muted .rpm-pill-icon {
      color: #10b981;
    }
    .rpm-drawer {
      width: 360px;
      max-height: 70vh;
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: #12161e;
      color: #eef2f6;
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.58);
      overflow: hidden;
    }
    .rpm-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 14px;
      background: #1a202c;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }
    .rpm-head-title {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 13px;
      font-weight: 700;
    }
    .rpm-head-title svg { color: #ff5722; }
    .rpm-close {
      background: transparent;
      border: none;
      color: #9aa4b2;
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      padding: 2px 6px;
      border-radius: 6px;
    }
    .rpm-close:hover { background: rgba(255,255,255,0.08); color: #fff; }
    .rpm-body {
      padding: 12px 14px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .rpm-post-card {
      background: #1a202c;
      border: 1px solid rgba(255,255,255,0.08);
      border-radius: 9px;
      padding: 9px 10px;
    }
    .rpm-post-title {
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.35;
      color: #f8fafc;
      margin-bottom: 4px;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .rpm-post-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: #9aa4b2;
    }
    .rpm-status {
      font-size: 12px;
      padding: 8px 10px;
      border-radius: 8px;
      background: rgba(59, 130, 246, 0.14);
      border: 1px solid rgba(59, 130, 246, 0.35);
      color: #bfdbfe;
      line-height: 1.35;
    }
    .rpm-status.error {
      background: rgba(239, 68, 68, 0.14);
      border-color: rgba(239, 68, 68, 0.45);
      color: #fecaca;
    }
    .rpm-progress {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .rpm-progress-track {
      height: 6px;
      border-radius: 999px;
      background: rgba(255,255,255,0.1);
      overflow: hidden;
    }
    .rpm-progress-fill {
      height: 100%;
      background: #ff4500;
      transition: width 0.18s ease;
    }
    .rpm-progress-label {
      font-size: 11px;
      color: #9aa4b2;
    }
    .rpm-list-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11.5px;
      color: #cbd5e1;
    }
    .rpm-link-btn {
      background: transparent;
      border: none;
      color: #ff7043;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      padding: 2px 4px;
    }
    .rpm-link-btn:hover { text-decoration: underline; }
    .rpm-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 220px;
      overflow-y: auto;
    }
    .rpm-item {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 7px 8px;
      border-radius: 8px;
      background: #171d27;
      border: 1px solid rgba(255,255,255,0.07);
    }
    .rpm-item input[type="checkbox"] {
      margin-top: 2px;
      accent-color: #ff4500;
      cursor: pointer;
    }
    .rpm-item-main {
      flex: 1;
      min-width: 0;
    }
    .rpm-item-snippet {
      font-size: 12px;
      line-height: 1.35;
      color: #e2e8f0;
      word-break: break-word;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .rpm-item-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 4px;
      font-size: 10.5px;
      color: #94a3b8;
    }
    .rpm-badge {
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
    }
    .rpm-badge.active { background: rgba(59,130,246,0.2); color: #93c5fd; }
    .rpm-badge.muted { background: rgba(16,185,129,0.2); color: #6ee7b7; }
    .rpm-badge.unknown { background: rgba(148,163,184,0.2); color: #cbd5e1; }
    .rpm-badge.failed { background: rgba(239,68,68,0.22); color: #fca5a5; }
    .rpm-opt {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 11.5px;
      color: #cbd5e1;
      cursor: pointer;
    }
    .rpm-opt input { accent-color: #ff4500; cursor: pointer; }
    .rpm-foot {
      display: flex;
      flex-direction: column;
      gap: 7px;
      padding: 10px 14px;
      background: #1a202c;
      border-top: 1px solid rgba(255,255,255,0.08);
    }
    .rpm-foot-actions {
      display: flex;
      gap: 8px;
    }
    .rpm-action-hint {
      font-size: 11px;
      line-height: 1.35;
      color: #94a3b8;
    }
    .rpm-btn {
      flex: 1;
      padding: 8px 8px;
      border-radius: 8px;
      border: 1px solid rgba(255,255,255,0.14);
      background: #252d3d;
      color: #f8fafc;
      font-size: 11.5px;
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
    }
    .rpm-btn:hover:not(:disabled) { background: #2f394d; }
    .rpm-btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .rpm-btn-primary {
      background: #ff4500;
      border-color: #ff4500;
      color: #ffffff;
    }
    .rpm-btn-primary:hover:not(:disabled) { background: #e03d00; }
    .rpm-empty {
      text-align: center;
      color: #94a3b8;
      font-size: 12px;
      padding: 16px 8px;
    }
  `;

  function ensureFloatingHost() {
    if (floatingHost && document.body.contains(floatingHost)) return floatingHost;
    floatingHost = document.createElement('div');
    floatingHost.id = 'rpm-floating-host';
    shadowRoot = floatingHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = SHADOW_CSS;
    shadowRoot.appendChild(style);
    const root = document.createElement('div');
    root.className = 'rpm-wrap';
    shadowRoot.appendChild(root);
    document.body.appendChild(floatingHost);
    return floatingHost;
  }

  function removeFloatingHost() {
    if (floatingHost) {
      floatingHost.remove();
      floatingHost = null;
      shadowRoot = null;
    }
  }

  function getCommentBadgeState(comment) {
    const result = state.resultMap.get(comment.fullname);
    if (result) {
      if (!result.ok) return { cls: 'failed', label: 'Failed' };
      return result.enabled ? { cls: 'active', label: 'Active' } : { cls: 'muted', label: 'Muted' };
    }
    const saved = state.scanData?.post?.postId ? state.mutedPosts[state.scanData.post.postId] : null;
    if (saved && Array.isArray(saved.mutedFullnames) && saved.mutedFullnames.includes(comment.fullname)) {
      return { cls: 'muted', label: 'Muted' };
    }
    if (comment.sendReplies === false) return { cls: 'muted', label: 'Muted' };
    if (comment.sendReplies === true) return { cls: 'active', label: 'Active' };
    return { cls: 'unknown', label: 'Unknown' };
  }

  function getPostSelfBadgeCls(post) {
    if (!post) return 'unknown';
    const result = state.resultMap.get(post.fullname);
    if (result) {
      if (!result.ok) return 'failed';
      return result.enabled ? 'active' : 'muted';
    }
    const saved = state.mutedPosts[post.postId];
    if (saved?.postMuted) return 'muted';
    if (post.sendReplies === false) return 'muted';
    if (post.sendReplies === true) return 'active';
    return 'unknown';
  }

  function formatDrawerCommentSummary(comments) {
    const total = comments.length;
    if (total === 0) return '0 comments';
    let active = 0;
    let muted = 0;
    let unknown = 0;
    let failed = 0;
    for (const c of comments) {
      const cls = getCommentBadgeState(c).cls;
      if (cls === 'active') active += 1;
      else if (cls === 'muted') muted += 1;
      else if (cls === 'failed') failed += 1;
      else unknown += 1;
    }
    const label = `${total} comment${total === 1 ? '' : 's'}`;
    if (muted === total) return `${label} • all ${total} muted`;
    if (active === total) return `${label} • ${total === 1 ? 'active' : `all ${total} active`}`;
    const parts = [];
    if (active > 0) parts.push(`${active} active`);
    if (muted > 0) parts.push(`${muted} muted`);
    if (unknown > 0) parts.push(`${unknown} unknown`);
    if (failed > 0) parts.push(`${failed} failed`);
    return parts.length > 0 ? `${label} • ${parts.join(', ')}` : label;
  }

  function summarizeDrawerSelection(comments, post) {
    const statuses = [];
    if (state.includePostSelf && post?.isPostAuthor) {
      statuses.push(getPostSelfBadgeCls(post));
    }
    for (const c of comments) {
      if (state.selectedIds.has(c.fullname)) {
        statuses.push(getCommentBadgeState(c).cls);
      }
    }
    const totalSelected = statuses.length;
    const alreadyMutedCount = statuses.filter((s) => s === 'muted').length;
    const alreadyActiveCount = statuses.filter((s) => s === 'active').length;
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
      hintText = `All ${totalSelected} selected are already muted. Re-mute keeps them muted; Unmute turns reply notifications back on.`;
    } else if (alreadyMutedCount > 0) {
      hintText = `Mute turns off reply notifications (${alreadyMutedCount} already muted stay muted). Unmute turns them back on.`;
    } else {
      hintText = `Mute turns off reply notifications for the ${totalSelected} selected item${totalSelected === 1 ? '' : 's'}. Unmute turns them back on.`;
    }

    return {
      totalSelected,
      muteLabel,
      muteIsPrimary,
      muteTitle,
      unmuteLabel,
      unmuteTitle,
      hintText,
    };
  }

  async function scanCurrentPost() {
    if (state.scanning || !state.currentPostId) return;
    state.scanning = true;
    state.statusMessage = '';
    state.statusError = false;
    state.progressText = 'Scanning post and your comment history...';
    state.progressPct = 15;
    renderFloatingUi();

    const response = await sendRuntimeMessage({
      type: 'RPM_SCAN_POST',
      input: window.location.href,
      requestId: `drawer-${Date.now()}`,
    });

    state.scanning = false;
    state.progressText = '';
    state.progressPct = 0;

    if (!response.ok) {
      state.statusMessage = response.error || 'Could not scan this post.';
      state.statusError = true;
      renderFloatingUi();
      return;
    }

    state.scanData = response;
    state.resultMap.clear();
    state.selectedIds = new Set();
    for (const comment of response.comments || []) {
      const badge = getCommentBadgeState(comment);
      if (badge.cls !== 'muted') {
        state.selectedIds.add(comment.fullname);
      }
    }
    if (state.selectedIds.size === 0 && (response.comments || []).length > 0) {
      for (const comment of response.comments) {
        state.selectedIds.add(comment.fullname);
      }
    }
    state.includePostSelf = Boolean(response.post?.isPostAuthor && response.post?.sendReplies !== false);
    state.hideInNotifications = response.savedRecord
      ? response.savedRecord.hideInNotifications !== false
      : true;

    renderFloatingUi();
  }

  async function mutateDrawerSelection(enabled) {
    if (state.mutating || !state.scanData?.post) return;
    const targets = Array.from(state.selectedIds);
    if (state.includePostSelf && state.scanData.post.isPostAuthor) {
      targets.unshift(state.scanData.post.fullname);
    }
    if (targets.length === 0) {
      state.statusMessage = 'Select at least one comment first.';
      state.statusError = true;
      renderFloatingUi();
      return;
    }

    state.mutating = true;
    state.statusMessage = '';
    state.statusError = false;
    state.progressText = `${enabled ? 'Unmuting' : 'Muting'} replies 0 / ${targets.length}...`;
    state.progressPct = 5;
    renderFloatingUi();

    const response = await sendRuntimeMessage({
      type: 'RPM_SET_NOTIFICATIONS',
      post: state.scanData.post,
      fullnames: targets,
      enabled,
      hideInNotifications: state.hideInNotifications,
      requestId: `drawer-mut-${Date.now()}`,
    });

    state.mutating = false;
    state.progressText = '';
    state.progressPct = 0;

    if (!response.ok) {
      state.statusMessage = response.error || 'Failed to update notifications.';
      state.statusError = true;
      renderFloatingUi();
      return;
    }

    if (response.mutedPosts) {
      state.mutedPosts = response.mutedPosts;
    }

    const batch = response.batch;
    for (const res of batch.results) {
      state.resultMap.set(res.fullname, { ok: res.ok, enabled, error: res.error });
      const comment = state.scanData.comments.find((c) => c.fullname === res.fullname);
      if (comment && res.ok) comment.sendReplies = enabled;
      if (res.fullname === state.scanData.post.fullname && res.ok) {
        state.scanData.post.sendReplies = enabled;
      }
    }

    state.statusMessage = batch.failed > 0
      ? `${enabled ? 'Unmuted' : 'Muted'} reply notifications for ${batch.succeeded} item(s); ${batch.failed} failed.`
      : `${enabled ? 'Unmuted (re-enabled)' : 'Muted'} reply notifications for ${batch.succeeded} item(s).`;
    state.statusError = batch.failed > 0;
    renderFloatingUi();
    enhanceNotificationsView();
  }

  function openDrawer() {
    state.drawerOpen = true;
    renderFloatingUi();
    if (!state.scanData || state.scanData.post?.postId !== state.currentPostId) {
      scanCurrentPost();
    }
  }

  function renderFloatingUi() {
    const postId = extractPostIdFromPathname(window.location.pathname);
    state.currentPostId = postId;

    if (!postId || !state.settings.showFloatingButton) {
      removeFloatingHost();
      return;
    }

    ensureFloatingHost();
    const wrap = shadowRoot.querySelector('.rpm-wrap');
    wrap.textContent = '';

    if (state.drawerOpen) {
      const comments = state.scanData?.comments || [];
      const post = state.scanData?.post || null;

      const bodyChildren = [];
      if (post) {
        bodyChildren.push(
          el('div', { className: 'rpm-post-card' }, [
            el('div', { className: 'rpm-post-title', textContent: post.title }),
            el('div', { className: 'rpm-post-meta' }, [
              el('span', { textContent: post.subreddit ? `r/${post.subreddit}` : 'Reddit post' }),
              el('button', {
                className: 'rpm-link-btn',
                textContent: state.scanning ? 'Scanning…' : 'Re-scan',
                disabled: state.scanning || state.mutating,
                onClick: scanCurrentPost,
              }),
            ]),
          ]),
        );
      }

      if (state.statusMessage) {
        bodyChildren.push(
          el('div', {
            className: `rpm-status${state.statusError ? ' error' : ''}`,
            textContent: state.statusMessage,
          }),
        );
      }

      if (state.progressText) {
        bodyChildren.push(
          el('div', { className: 'rpm-progress' }, [
            el('div', { className: 'rpm-progress-track' }, [
              el('div', { className: 'rpm-progress-fill', style: { width: `${Math.max(4, state.progressPct)}%` } }),
            ]),
            el('div', { className: 'rpm-progress-label', textContent: state.progressText }),
          ]),
        );
      }

      if (post?.isPostAuthor) {
        bodyChildren.push(
          el('label', { className: 'rpm-opt' }, [
            el('input', {
              type: 'checkbox',
              checked: state.includePostSelf,
              onChange: (e) => {
                state.includePostSelf = e.target.checked;
                renderFloatingUi();
              },
            }),
            el('span', { textContent: 'Also include the post itself (you authored it)' }),
          ]),
        );
      }

      if (state.scanData && !state.scanning) {
        if (comments.length === 0) {
          bodyChildren.push(
            el('div', {
              className: 'rpm-empty',
              textContent: 'No comments by you were found on this post.',
            }),
          );
        } else {
          const allSelected = state.selectedIds.size === comments.length;
          bodyChildren.push(
            el('div', { className: 'rpm-list-head' }, [
              el('span', { textContent: formatDrawerCommentSummary(comments) }),
              el('button', {
                className: 'rpm-link-btn',
                textContent: allSelected ? 'Deselect all' : 'Select all',
                onClick: () => {
                  if (allSelected) {
                    state.selectedIds.clear();
                  } else {
                    comments.forEach((c) => state.selectedIds.add(c.fullname));
                  }
                  renderFloatingUi();
                },
              }),
            ]),
          );

          const items = comments.map((comment) => {
            const badge = getCommentBadgeState(comment);
            return el('div', { className: 'rpm-item' }, [
              el('input', {
                type: 'checkbox',
                checked: state.selectedIds.has(comment.fullname),
                onChange: (e) => {
                  if (e.target.checked) {
                    state.selectedIds.add(comment.fullname);
                  } else {
                    state.selectedIds.delete(comment.fullname);
                  }
                  renderFloatingUi();
                },
              }),
              el('div', { className: 'rpm-item-main' }, [
                el('div', {
                  className: 'rpm-item-snippet',
                  textContent: comment.snippet || '(No comment text available)',
                }),
                el('div', { className: 'rpm-item-meta' }, [
                  el('span', { className: `rpm-badge ${badge.cls}`, textContent: badge.label }),
                  comment.score !== null ? el('span', { textContent: `${comment.score} pts` }) : null,
                ]),
              ]),
            ]);
          });
          bodyChildren.push(el('div', { className: 'rpm-list' }, items));
        }

        bodyChildren.push(
          el('label', { className: 'rpm-opt' }, [
            el('input', {
              type: 'checkbox',
              checked: state.hideInNotifications,
              onChange: (e) => {
                state.hideInNotifications = e.target.checked;
              },
            }),
            el('span', { textContent: 'Hide existing alerts in Notifications/Inbox' }),
          ]),
        );
      } else if (state.scanning && !post) {
        bodyChildren.push(el('div', { className: 'rpm-empty', textContent: 'Scanning this post for your comments...' }));
      }

      const selSummary = summarizeDrawerSelection(comments, post);
      const drawer = el('div', { className: 'rpm-drawer' }, [
        el('div', { className: 'rpm-head' }, [
          el('div', { className: 'rpm-head-title' }, [
            createBellSlashIcon(15),
            el('span', { textContent: 'Mute My Replies' }),
          ]),
          el('button', {
            className: 'rpm-close',
            title: 'Close',
            textContent: '×',
            onClick: () => {
              state.drawerOpen = false;
              renderFloatingUi();
            },
          }),
        ]),
        el('div', { className: 'rpm-body' }, bodyChildren),
        el('div', { className: 'rpm-foot' }, [
          el('div', { className: 'rpm-foot-actions' }, [
            el('button', {
              className: `rpm-btn${selSummary.muteIsPrimary ? ' rpm-btn-primary' : ''}`,
              textContent: selSummary.muteLabel,
              title: selSummary.muteTitle,
              disabled: state.scanning || state.mutating || !state.scanData || selSummary.totalSelected === 0,
              onClick: () => mutateDrawerSelection(false),
            }),
            el('button', {
              className: 'rpm-btn',
              textContent: selSummary.unmuteLabel,
              title: selSummary.unmuteTitle,
              disabled: state.scanning || state.mutating || !state.scanData || selSummary.totalSelected === 0,
              onClick: () => mutateDrawerSelection(true),
            }),
          ]),
          state.scanData ? el('div', { className: 'rpm-action-hint', textContent: selSummary.hintText }) : null,
        ]),
      ]);
      wrap.appendChild(drawer);
    }

    const saved = state.mutedPosts[postId];
    const mutedCount = saved?.mutedFullnames?.length || 0;
    const isMuted = isPostMutedRecord(saved);
    const pillLabel = isMuted
      ? (mutedCount > 0 ? `Muted (${mutedCount})` : 'Post muted')
      : 'Mute my replies';

    const pill = el('button', {
      className: `rpm-pill${isMuted ? ' muted' : ''}`,
      title: 'Find and turn off reply notifications for your comments on this post',
      onClick: () => {
        if (state.drawerOpen) {
          state.drawerOpen = false;
          renderFloatingUi();
        } else {
          openDrawer();
        }
      },
    }, [
      el('span', { className: 'rpm-pill-icon' }, createBellSlashIcon(15)),
      el('span', { textContent: pillLabel }),
    ]);

    wrap.appendChild(pill);
  }

  function injectOldRedditPostLink() {
    if (!state.settings.showFloatingButton) return;
    if (!extractPostIdFromPathname(window.location.pathname)) return;
    const buttonsList = document.querySelector('#siteTable .top-matter .flat-list.buttons');
    if (!buttonsList || buttonsList.querySelector('.rpm-old-post-item')) return;

    const li = el('li', { className: 'rpm-old-post-item' }, [
      el('a', {
        href: '#',
        className: 'rpm-old-post-link',
        textContent: 'mute my replies',
        onClick: (e) => {
          e.preventDefault();
          openDrawer();
        },
      }),
    ]);
    buttonsList.appendChild(li);
  }

  // ---- Notifications & Inbox Enhancement ----

  const INBOX_BANNER_CSS = `
    :host {
      all: initial;
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 2147483640;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    }
    * { box-sizing: border-box; }
    .rpm-inbox-pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      max-width: calc(100vw - 40px);
      padding: 8px 12px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: #171c25;
      color: #eef2f6;
      font-size: 12.5px;
      font-weight: 500;
      line-height: 1.2;
      white-space: nowrap;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
    }
    .rpm-inbox-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #ff5722;
      flex: 0 0 auto;
    }
    .rpm-inbox-text {
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .rpm-inbox-toggle {
      flex: 0 0 auto;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      background: rgba(255, 255, 255, 0.08);
      color: #ffffff;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .rpm-inbox-toggle:hover {
      background: #ff4500;
      border-color: #ff4500;
    }
    .rpm-inbox-close {
      flex: 0 0 auto;
      background: transparent;
      border: none;
      color: #9aa4b2;
      font-size: 16px;
      line-height: 1;
      padding: 0 2px;
      cursor: pointer;
      border-radius: 4px;
    }
    .rpm-inbox-close:hover {
      color: #ffffff;
    }
  `;

  function ensureInboxBannerHost() {
    if (inboxBannerHost && document.body.contains(inboxBannerHost)) return inboxBannerHost;
    inboxBannerHost = document.createElement('div');
    inboxBannerHost.id = 'rpm-inbox-banner-host';
    inboxBannerShadow = inboxBannerHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = INBOX_BANNER_CSS;
    inboxBannerShadow.appendChild(style);
    const pill = document.createElement('div');
    pill.className = 'rpm-inbox-pill';
    inboxBannerShadow.appendChild(pill);
    document.body.appendChild(inboxBannerHost);
    return inboxBannerHost;
  }

  function removeInboxBannerHost() {
    if (inboxBannerHost) {
      inboxBannerHost.remove();
      inboxBannerHost = null;
      inboxBannerShadow = null;
    }
  }

  function setRowHidden(row, hidden) {
    if (!row) return;
    if (hidden) {
      if (row.getAttribute('data-rpm-hidden') !== 'true') {
        row.dataset.rpmPrevDisplay = row.style.getPropertyValue('display');
        row.dataset.rpmPrevDisplayPriority = row.style.getPropertyPriority('display');
        row.setAttribute('data-rpm-hidden', 'true');
      }
      row.classList.add('rpm-hidden-row');
      row.style.setProperty('display', 'none', 'important');
      return;
    }

    row.classList.remove('rpm-hidden-row');
    if (row.getAttribute('data-rpm-hidden') === 'true') {
      const prev = row.dataset.rpmPrevDisplay || '';
      const prevPriority = row.dataset.rpmPrevDisplayPriority || '';
      if (prev) {
        row.style.setProperty('display', prev, prevPriority);
      } else {
        row.style.removeProperty('display');
      }
      delete row.dataset.rpmPrevDisplay;
      delete row.dataset.rpmPrevDisplayPriority;
      row.removeAttribute('data-rpm-hidden');
    }
  }

  function cleanupNotificationsEnhancements() {
    removeInboxBannerHost();
    const legacyBanner = document.querySelector('.rpm-hidden-banner');
    if (legacyBanner) legacyBanner.remove();

    const hiddenRows = querySelectorAllDeep('[data-rpm-hidden="true"]');
    for (const row of hiddenRows) {
      setRowHidden(row, false);
    }

    const buttons = querySelectorAllDeep('.rpm-mute-btn');
    for (const btn of buttons) {
      const parentLi = btn.parentElement && btn.parentElement.tagName === 'LI' ? btn.parentElement : null;
      btn.remove();
      if (parentLi && parentLi.children.length === 0 && !parentLi.textContent.trim()) {
        parentLi.remove();
      }
    }

    const taggedRows = querySelectorAllDeep('[data-rpm-post-id]');
    for (const row of taggedRows) {
      processedAnchors.delete(row);
      row.removeAttribute('data-rpm-post-id');
    }

    const positionedHosts = querySelectorAllDeep('.rpm-notif-row-positioned');
    for (const host of positionedHosts) {
      host.classList.remove('rpm-notif-row-positioned');
      host.style.removeProperty('padding-right');
    }
  }

  function isInsideExcludedChrome(node) {
    let curr = node;
    for (let depth = 0; depth < 10 && curr && curr !== document.body; depth++) {
      const tag = (curr.tagName || '').toLowerCase();
      if (tag === 'nav' || tag === 'aside' || tag === 'header' || tag === 'footer') {
        return true;
      }
      if (curr.id === 'rpm-floating-host' || curr.id === 'rpm-inbox-banner-host') {
        return true;
      }
      curr = curr.parentElement || (curr.getRootNode && curr.getRootNode().host) || null;
    }
    return false;
  }

  function isMultiItemContainer(node) {
    const links = querySelectorAllDeep('a[href*="/comments/"]', node);
    const postIds = new Set();
    const commentIds = new Set();
    for (const link of links) {
      const href = link.getAttribute('href') || link.href || '';
      const pid = extractPostIdFromHref(href);
      if (pid) {
        postIds.add(pid);
        if (postIds.size > 1) return true;
      }
      const commentMatch = href.match(/\/comments\/[a-z0-9]{5,10}\/[^/?#]*\/([a-z0-9]{5,10})(?:[/?#]|$)/i);
      if (commentMatch) {
        commentIds.add(commentMatch[1].toLowerCase());
        if (commentIds.size > 1) return true;
      }
    }
    return false;
  }

  function findNotificationRowContainer(anchor) {
    // Old Reddit message/inbox items
    const oldThing = anchor.closest('.thing.message, .thing.comment, .thing.link');
    if (oldThing) return oldThing;

    // Modern Shreddit notification rows: pick the first (innermost) single-item row container
    let curr = anchor;
    let firstSizedContainer = null;
    for (let depth = 0; depth < 8 && curr && curr !== document.body; depth++) {
      const tag = (curr.tagName || '').toLowerCase();
      const role = curr.getAttribute ? curr.getAttribute('role') : null;
      if (
        tag === 'ul' ||
        tag === 'ol' ||
        role === 'list' ||
        tag === 'main' ||
        tag === 'section' ||
        tag === 'nav' ||
        tag === 'aside' ||
        tag === 'header' ||
        tag === 'footer' ||
        tag === 'body'
      ) {
        break;
      }
      if (curr !== anchor && isMultiItemContainer(curr)) {
        break;
      }
      if (tag === 'article' || role === 'listitem' || tag === 'li') {
        return curr;
      }
      if (!firstSizedContainer && tag !== 'a' && curr.getBoundingClientRect) {
        const rect = curr.getBoundingClientRect();
        if (rect.height >= 40 && rect.height <= 220) {
          firstSizedContainer = curr;
        }
      }
      curr = curr.parentElement || (curr.getRootNode && curr.getRootNode().host) || null;
    }

    if (firstSizedContainer) return firstSizedContainer;

    let parent = anchor.parentElement;
    while (parent && parent.tagName === 'A') {
      parent = parent.parentElement;
    }
    if (parent && parent !== document.body && !isMultiItemContainer(parent)) {
      return parent;
    }
    return null;
  }

  function findFullWidthNotificationHost(row) {
    let best = row;
    let curr = row.parentElement;
    for (let depth = 0; depth < 6 && curr && curr !== document.body; depth++) {
      const tag = (curr.tagName || '').toLowerCase();
      const role = curr.getAttribute ? curr.getAttribute('role') : null;
      if (
        tag === 'ul' ||
        tag === 'ol' ||
        role === 'list' ||
        tag === 'main' ||
        tag === 'section' ||
        tag === 'nav' ||
        tag === 'aside' ||
        tag === 'header' ||
        tag === 'footer' ||
        tag === 'body' ||
        tag === 'a'
      ) {
        break;
      }
      if (isMultiItemContainer(curr)) {
        break;
      }
      best = curr;
      curr = curr.parentElement;
    }
    return best;
  }

  function injectInlineMuteButton(row, anchor, postId) {
    const btn = createInlineMuteButton(postId);
    const oldButtons = row.querySelector(':scope > .entry .flat-list.buttons');
    if (oldButtons) {
      oldButtons.appendChild(el('li', null, [btn]));
      return;
    }

    if (row.tagName !== 'A' && row.getRootNode() === document && !row.closest('a')) {
      const host = findFullWidthNotificationHost(row);
      btn.classList.add('rpm-mute-btn-header-right');
      host.classList.add('rpm-notif-row-positioned');

      // Avoid overlapping any native right-side action/menu button on the row
      const nativeRightBtns = host.querySelectorAll('button, [role="button"]');
      let rightOffset = 16;
      if (host.getBoundingClientRect) {
        const hostRect = host.getBoundingClientRect();
        for (const nb of nativeRightBtns) {
          if (nb === btn || nb.classList.contains('rpm-mute-btn')) continue;
          const nbRect = nb.getBoundingClientRect();
          if (nbRect.width === 0 || nbRect.height === 0) continue;
          const distFromRight = hostRect.right - nbRect.right;
          if (distFromRight >= 0 && distFromRight < 60) {
            rightOffset = Math.max(rightOffset, Math.round(hostRect.right - nbRect.left + 8));
          }
        }
      }
      btn.style.right = `${rightOffset}px`;
      if (rightOffset > 16) {
        host.style.setProperty('padding-right', `${rightOffset + 88}px`, 'important');
      }

      host.appendChild(btn);
      return;
    }

    let anchorEdge = anchor;
    while (anchorEdge.parentElement && anchorEdge.parentElement.tagName === 'A') {
      anchorEdge = anchorEdge.parentElement;
    }
    const parent = anchorEdge.parentNode;
    if (parent && parent.tagName !== 'A') {
      parent.insertBefore(btn, anchorEdge.nextSibling);
    }
  }

  function createInlineMuteButton(postId) {
    const record = state.mutedPosts[postId];
    const isMuted = isPostMutedRecord(record);
    const btn = el('button', {
      type: 'button',
      className: `rpm-mute-btn${isMuted ? ' rpm-is-muted' : ''}`,
      'data-rpm-post-id': postId,
      textContent: isMuted ? 'Muted' : 'Mute post',
      title: 'Turn off reply notifications for all of your comments on this post',
      onClick: async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = 'Muting…';

        const response = await sendRuntimeMessage({
          type: 'RPM_QUICK_MUTE_POST',
          postId,
          requestId: `quick-${Date.now()}`,
        });

        btn.disabled = false;
        if (!response.ok) {
          btn.textContent = 'Mute post';
          showToast(response.error || 'Could not mute post notifications.', true);
          return;
        }

        if (response.mutedPosts) {
          state.mutedPosts = response.mutedPosts;
        }

        if (response.batch && response.batch.succeeded > 0) {
          state.bannerDismissed = false;
          btn.textContent = 'Muted';
          btn.classList.add('rpm-is-muted');
          showToast(
            `Turned off ${response.batch.succeeded} notification source(s)` +
              (response.batch.failed > 0 ? ` (${response.batch.failed} failed)` : '.'),
            response.batch.failed > 0,
          );
        } else if (response.skippedAlreadyMuted > 0) {
          state.bannerDismissed = false;
          btn.textContent = 'Muted';
          btn.classList.add('rpm-is-muted');
          showToast('All discovered comments on this post were already muted.', false);
        } else {
          btn.textContent = 'Mute post';
          showToast(response.message || 'No active comments by you found on that post.', false);
        }

        enhanceNotificationsView();
      },
    });
    return btn;
  }

  function updateHiddenBanner(hiddenCount) {
    const legacyBanner = document.querySelector('.rpm-hidden-banner');
    if (legacyBanner) legacyBanner.remove();

    if (state.bannerDismissed) {
      removeInboxBannerHost();
      return;
    }

    if (hiddenCount === 0 && !state.showHiddenNotifications) {
      removeInboxBannerHost();
      return;
    }

    const totalMatchingHidden = countMutedRowsOnPage();
    if (totalMatchingHidden === 0) {
      removeInboxBannerHost();
      return;
    }

    ensureInboxBannerHost();
    const pill = inboxBannerShadow.querySelector('.rpm-inbox-pill');
    pill.textContent = '';

    const label = state.showHiddenNotifications
      ? `Showing ${totalMatchingHidden} muted notification${totalMatchingHidden === 1 ? '' : 's'}`
      : `Hid ${totalMatchingHidden} muted notification${totalMatchingHidden === 1 ? '' : 's'}`;

    pill.appendChild(el('span', { className: 'rpm-inbox-dot' }));
    pill.appendChild(el('span', { className: 'rpm-inbox-text', textContent: label }));
    pill.appendChild(
      el('button', {
        type: 'button',
        className: 'rpm-inbox-toggle',
        textContent: state.showHiddenNotifications ? 'Hide' : 'Show',
        onClick: () => {
          state.showHiddenNotifications = !state.showHiddenNotifications;
          state.bannerDismissed = false;
          enhanceNotificationsView();
        },
      }),
    );
    pill.appendChild(
      el('button', {
        type: 'button',
        className: 'rpm-inbox-close',
        title: 'Dismiss',
        textContent: '×',
        onClick: () => {
          state.bannerDismissed = true;
          removeInboxBannerHost();
        },
      }),
    );
  }

  function countMutedRowsOnPage() {
    const rows = querySelectorAllDeep('[data-rpm-post-id]');
    let count = 0;
    const seen = new Set();
    for (const row of rows) {
      if (row.classList.contains('rpm-mute-btn')) continue;
      if (seen.has(row)) continue;
      seen.add(row);
      const pid = row.getAttribute('data-rpm-post-id');
      if (pid && isPostHiddenInNotifications(pid)) {
        count += 1;
      }
    }
    return count;
  }

  function enhanceNotificationsView() {
    if (!isNotificationsPage() || !state.settings.enhanceNotificationsPage) {
      cleanupNotificationsEnhancements();
      return;
    }

    const feedRoot = document.querySelector('#siteTable') || document.querySelector('main');
    if (!feedRoot) {
      removeInboxBannerHost();
      return;
    }

    const anchors = querySelectorAllDeep('a[href*="/comments/"]', feedRoot);
    const rowsToSync = new Map();

    for (const anchor of anchors) {
      if (isInsideExcludedChrome(anchor)) continue;
      const postId = extractPostIdFromHref(anchor.getAttribute('href') || anchor.href);
      if (!postId) continue;

      const row = findNotificationRowContainer(anchor);
      if (!row || row.tagName === 'BODY' || row.tagName === 'MAIN' || row === feedRoot) continue;
      row.setAttribute('data-rpm-post-id', postId);
      rowsToSync.set(row, postId);

      if (!processedAnchors.has(row) && !row.querySelector('.rpm-mute-btn')) {
        processedAnchors.add(row);
        injectInlineMuteButton(row, anchor, postId);
      }
    }

    let hiddenCount = 0;
    for (const [row, postId] of rowsToSync.entries()) {
      const btn = row.querySelector('.rpm-mute-btn');
      if (btn && !btn.disabled) {
        const isMuted = isPostMutedRecord(state.mutedPosts[postId]);
        btn.textContent = isMuted ? 'Muted' : 'Mute post';
        btn.classList.toggle('rpm-is-muted', isMuted);
      }

      const shouldHide = state.settings.hideMutedInNotifications &&
        !state.showHiddenNotifications &&
        isPostHiddenInNotifications(postId);
      setRowHidden(row, shouldHide);
      if (shouldHide) hiddenCount += 1;
    }

    updateHiddenBanner(hiddenCount);
  }

  function scheduleEnhancement() {
    if (enhanceTimer) clearTimeout(enhanceTimer);
    enhanceTimer = setTimeout(() => {
      enhanceTimer = null;
      renderFloatingUi();
      injectOldRedditPostLink();
      enhanceNotificationsView();
    }, 250);
  }

  function handleRouteChange() {
    const href = window.location.href;
    if (href === state.lastHref) return;
    state.lastHref = href;
    state.scanData = null;
    state.resultMap.clear();
    state.selectedIds.clear();
    state.statusMessage = '';
    state.showHiddenNotifications = false;
    state.bannerDismissed = false;
    scheduleEnhancement();
  }

  // ---- Message Listener ----

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'RPM_PROXY_FETCH') {
      handleProxyFetch(message)
        .then(sendResponse)
        .catch((err) => {
          sendResponse({
            ok: false,
            status: 0,
            statusText: err instanceof Error ? err.message : String(err),
            url: window.location.origin,
            text: '',
            headers: {},
          });
        });
      return true;
    }

    if (message.type === 'RPM_COLLECT_DOM_COMMENTS') {
      try {
        const comments = collectDomComments(message.username);
        sendResponse({ ok: true, comments });
      } catch (err) {
        sendResponse({ ok: false, comments: [], error: err instanceof Error ? err.message : String(err) });
      }
      return false;
    }

    if (message.type === 'RPM_MUTED_POSTS_UPDATED') {
      state.mutedPosts = message.mutedPosts || {};
      state.bannerDismissed = false;
      scheduleEnhancement();
      return false;
    }

    if (message.type === 'RPM_SETTINGS_UPDATED') {
      state.settings = { ...DEFAULT_SETTINGS, ...(message.settings || {}) };
      scheduleEnhancement();
      return false;
    }

    if (message.type === 'RPM_PROGRESS') {
      if (state.drawerOpen && (state.scanning || state.mutating)) {
        if (message.stage === 'scan') {
          state.progressText = message.phase === 'history'
            ? `Scanning comment history (page ${message.pagesScanned || 1}/${message.maxPages || 10})...`
            : (message.message || 'Scanning post comment tree...');
          state.progressPct = message.phase === 'history'
            ? Math.min(90, 25 + (message.pagesScanned || 0) * 10)
            : 20;
        } else if (message.stage === 'mutate' && message.total > 0) {
          state.progressText = `${message.enabled ? 'Unmuting' : 'Muting'} replies ${message.completed}/${message.total}...`;
          state.progressPct = Math.round((message.completed / message.total) * 100);
        }
        renderFloatingUi();
      }
      return false;
    }

    return false;
  });

  // ---- Init ----

  async function init() {
    const response = await sendRuntimeMessage({ type: 'RPM_GET_STATE' });
    if (response && response.ok) {
      state.settings = { ...DEFAULT_SETTINGS, ...(response.settings || {}) };
      state.mutedPosts = response.mutedPosts || {};
    }

    renderFloatingUi();
    injectOldRedditPostLink();
    enhanceNotificationsView();

    window.addEventListener('popstate', handleRouteChange);
    window.addEventListener('hashchange', handleRouteChange);
    setInterval(handleRouteChange, 800);

    const observer = new MutationObserver(() => {
      if (isNotificationsPage() || !floatingHost) {
        scheduleEnhancement();
      }
    });
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  init();
})();
