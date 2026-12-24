import { parseRedditPostUrl } from './lib/url-parser.js';
import {
  PRIMARY_ORIGIN,
  FALLBACK_ORIGIN,
  createOriginTransport,
  resolveShareLink,
  fetchAuthContext,
  discoverUserCommentsOnPost,
  setReplyNotificationsBatch,
} from './lib/reddit-api.js';
import {
  getSettings,
  saveSettings,
  getMutedPosts,
  getMutedPost,
  saveMutedPost,
  updateMutedPost,
  removeMutedPost,
} from './lib/storage.js';

const REDDIT_TAB_PATTERNS = [
  'https://www.reddit.com/*',
  'https://old.reddit.com/*',
  'https://sh.reddit.com/*',
  'https://new.reddit.com/*',
];

const REDDIT_HOST_RE = /^(?:www|old|sh|new)\.reddit\.com$/i;

function isSupportedRedditUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && REDDIT_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

async function findRedditTab(preferredTabId = null) {
  if (typeof preferredTabId === 'number' && preferredTabId >= 0) {
    try {
      const tab = await chrome.tabs.get(preferredTabId);
      if (tab && tab.id !== undefined && isSupportedRedditUrl(tab.url)) {
        return tab;
      }
    } catch {
      // Tab may have closed or lacked permission
    }
  }

  try {
    const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTabs[0] && activeTabs[0].id !== undefined && isSupportedRedditUrl(activeTabs[0].url)) {
      return activeTabs[0];
    }
  } catch {
    // Ignore query errors
  }

  try {
    const tabs = await chrome.tabs.query({ url: REDDIT_TAB_PATTERNS });
    return tabs.find((tab) => tab.id !== undefined && isSupportedRedditUrl(tab.url)) || null;
  } catch {
    return null;
  }
}

function toSameOriginPath(urlOrPath, origin) {
  if (typeof urlOrPath !== 'string') return null;
  if (urlOrPath.startsWith('/') && !urlOrPath.startsWith('//')) {
    return urlOrPath;
  }
  try {
    const parsed = new URL(urlOrPath);
    if (parsed.origin === origin) {
      return `${parsed.pathname}${parsed.search}`;
    }
  } catch {
    return null;
  }
  return null;
}

function createTabProxyTransport(tabId, tabOrigin, directFallback) {
  return async function proxyTransport(urlOrPath, options = {}) {
    const relativePath = toSameOriginPath(urlOrPath, tabOrigin);
    if (!relativePath) {
      return directFallback(urlOrPath, options);
    }

    try {
      const response = await chrome.tabs.sendMessage(tabId, {
        type: 'RPM_PROXY_FETCH',
        path: relativePath,
        method: options.method || 'GET',
        headers: options.headers || {},
        body: options.body,
      });
      if (response && typeof response.status === 'number') {
        return response;
      }
    } catch {
      // Content script may not be injected yet (e.g., tab opened before install)
    }

    return directFallback(relativePath, options);
  };
}

async function buildTransports(preferredTabId = null) {
  const redditTab = await findRedditTab(preferredTabId);
  const directPrimary = createOriginTransport(PRIMARY_ORIGIN);
  const directOld = createOriginTransport(FALLBACK_ORIGIN);

  if (redditTab && redditTab.id !== undefined) {
    const tabOrigin = new URL(redditTab.url).origin;
    const directForTab = createOriginTransport(tabOrigin);
    const transport = createTabProxyTransport(redditTab.id, tabOrigin, directForTab);
    const fallbackTransport = tabOrigin === FALLBACK_ORIGIN ? directPrimary : directOld;
    return {
      tab: redditTab,
      origin: tabOrigin,
      transport,
      fallbackTransport,
    };
  }

  return {
    tab: null,
    origin: PRIMARY_ORIGIN,
    transport: directPrimary,
    fallbackTransport: directOld,
  };
}

async function collectDomCommentsFromTab(tabId, postId, username) {
  if (typeof tabId !== 'number' || tabId < 0 || !postId || !username) {
    return [];
  }
  try {
    const tab = await chrome.tabs.get(tabId);
    const parsed = parseRedditPostUrl(tab?.url || '');
    if (!parsed || parsed.postId !== postId.toLowerCase()) {
      return [];
    }
    const response = await chrome.tabs.sendMessage(tabId, {
      type: 'RPM_COLLECT_DOM_COMMENTS',
      username,
    });
    return Array.isArray(response?.comments) ? response.comments : [];
  } catch {
    return [];
  }
}

async function broadcastToRedditTabs(message) {
  try {
    const tabs = await chrome.tabs.query({ url: REDDIT_TAB_PATTERNS });
    await Promise.all(
      tabs
        .filter((tab) => tab.id !== undefined)
        .map((tab) => chrome.tabs.sendMessage(tab.id, message).catch(() => {})),
    );
  } catch {
    // Ignore broadcast failures
  }
}

function broadcastProgress(payload, targetTabId = null) {
  const message = { type: 'RPM_PROGRESS', ...payload };
  try {
    chrome.runtime.sendMessage(message).catch(() => {});
  } catch {
    // Popup may be closed
  }
  if (typeof targetTabId === 'number' && targetTabId >= 0) {
    try {
      chrome.tabs.sendMessage(targetTabId, message).catch(() => {});
    } catch {
      // Tab may be unavailable
    }
  }
}

async function resolveTargetPost(input, transport) {
  const parsed = parseRedditPostUrl(input);
  if (!parsed) {
    throw new Error('Please enter a valid Reddit post URL, share link, or post ID.');
  }
  if (parsed.isShareLink) {
    return resolveShareLink(parsed.shareUrl, transport);
  }
  return parsed;
}

async function persistMuteOutcome({ post, enabled, batch, hideInNotifications }) {
  const existing = await getMutedPost(post.postId);
  const existingSet = new Set((existing?.mutedFullnames || []).map((f) => f.toLowerCase()));
  const postFullname = (post.fullname || `t3_${post.postId}`).toLowerCase();
  let postMuted = Boolean(existing?.postMuted);

  for (const result of batch.results) {
    if (!result.ok) continue;
    const id = result.fullname.toLowerCase();
    if (id === postFullname) {
      postMuted = !enabled;
    } else if (!enabled) {
      existingSet.add(id);
    } else {
      existingSet.delete(id);
    }
  }

  const mutedFullnames = Array.from(existingSet);
  const nextHide = typeof hideInNotifications === 'boolean'
    ? hideInNotifications
    : (existing ? existing.hideInNotifications !== false : true);

  const record = await saveMutedPost({
    postId: post.postId,
    fullname: postFullname,
    title: post.title || existing?.title || `Post ${post.postId}`,
    subreddit: post.subreddit || existing?.subreddit || null,
    permalink: post.permalink || existing?.permalink || `https://www.reddit.com/comments/${post.postId}/`,
    isPostAuthor: Boolean(post.isPostAuthor ?? existing?.isPostAuthor),
    mutedFullnames,
    mutedCount: mutedFullnames.length,
    postMuted,
    hideInNotifications: nextHide,
    lastMutedAt: !enabled && batch.succeeded > 0 ? Date.now() : (existing?.lastMutedAt || Date.now()),
  });

  const mutedPosts = await getMutedPosts();
  await broadcastToRedditTabs({ type: 'RPM_MUTED_POSTS_UPDATED', mutedPosts });
  return { record, mutedPosts };
}

async function handleGetAuth(msg) {
  const { transport, fallbackTransport } = await buildTransports(msg.tabId ?? null);
  const auth = await fetchAuthContext(transport, fallbackTransport);
  return {
    ok: true,
    auth: {
      loggedIn: auth.loggedIn,
      username: auth.username,
      hasModhash: Boolean(auth.modhash),
      baseOrigin: auth.baseOrigin,
    },
  };
}

async function handleScanPost(msg, sender) {
  const tabId = typeof msg.tabId === 'number' ? msg.tabId : sender?.tab?.id ?? null;
  const requestId = msg.requestId || null;
  const { transport, fallbackTransport } = await buildTransports(tabId);

  const target = await resolveTargetPost(msg.input, transport);
  const auth = await fetchAuthContext(transport, fallbackTransport);
  if (!auth.loggedIn || !auth.username) {
    return {
      ok: false,
      error: 'Please sign in to Reddit in your browser first, then try again.',
      auth: { loggedIn: false, username: null, hasModhash: false, baseOrigin: auth.baseOrigin },
    };
  }

  const domComments = await collectDomCommentsFromTab(tabId, target.postId, auth.username);
  const discovery = await discoverUserCommentsOnPost({
    postId: target.postId,
    username: auth.username,
    domComments,
    onProgress: (progress) => {
      broadcastProgress({ requestId, stage: 'scan', ...progress }, tabId);
    },
    transport,
    fallbackTransport,
  });

  const savedRecord = await getMutedPost(discovery.post.postId);
  return {
    ok: true,
    auth: {
      loggedIn: true,
      username: auth.username,
      hasModhash: Boolean(auth.modhash),
      baseOrigin: auth.baseOrigin,
    },
    post: discovery.post,
    comments: discovery.comments,
    historyScan: discovery.historyScan,
    savedRecord,
  };
}

async function handleSetNotifications(msg, sender) {
  const tabId = typeof msg.tabId === 'number' ? msg.tabId : sender?.tab?.id ?? null;
  const requestId = msg.requestId || null;
  const enabled = Boolean(msg.enabled);
  const fullnames = Array.isArray(msg.fullnames) ? msg.fullnames : [];
  if (!msg.post || !msg.post.postId) {
    throw new Error('Missing post metadata.');
  }
  if (fullnames.length === 0) {
    return { ok: false, error: 'No comments or post selected.' };
  }

  const { transport, fallbackTransport } = await buildTransports(tabId);
  const auth = await fetchAuthContext(transport, fallbackTransport);
  if (!auth.loggedIn) {
    return { ok: false, error: 'Please sign in to Reddit in your browser first.' };
  }

  const settings = await getSettings();
  const batch = await setReplyNotificationsBatch({
    fullnames,
    enabled,
    modhash: auth.modhash,
    baseOrigin: auth.baseOrigin,
    delayMs: settings.requestDelayMs,
    transport,
    fallbackTransport,
    onProgress: (progress) => {
      broadcastProgress({ requestId, stage: 'mutate', enabled, ...progress }, tabId);
    },
  });

  const { record, mutedPosts } = await persistMuteOutcome({
    post: msg.post,
    enabled,
    batch,
    hideInNotifications: msg.hideInNotifications,
  });

  return {
    ok: true,
    batch,
    record,
    mutedPosts,
  };
}

async function handleQuickMutePost(msg, sender) {
  const tabId = typeof msg.tabId === 'number' ? msg.tabId : sender?.tab?.id ?? null;
  const requestId = msg.requestId || null;
  const input = msg.postId || msg.url;
  const { transport, fallbackTransport } = await buildTransports(tabId);

  const target = await resolveTargetPost(input, transport);
  const auth = await fetchAuthContext(transport, fallbackTransport);
  if (!auth.loggedIn || !auth.username) {
    return { ok: false, error: 'Please sign in to Reddit first.' };
  }

  const domComments = await collectDomCommentsFromTab(tabId, target.postId, auth.username);
  const discovery = await discoverUserCommentsOnPost({
    postId: target.postId,
    username: auth.username,
    domComments,
    onProgress: (progress) => {
      broadcastProgress({ requestId, stage: 'scan', ...progress }, tabId);
    },
    transport,
    fallbackTransport,
  });

  const targets = [];
  let skippedAlreadyMuted = 0;

  if (discovery.post.isPostAuthor && discovery.post.sendReplies !== false) {
    targets.push(discovery.post.fullname);
  }
  for (const comment of discovery.comments) {
    if (comment.sendReplies === false) {
      skippedAlreadyMuted += 1;
      continue;
    }
    targets.push(comment.fullname);
  }

  if (targets.length === 0) {
    const mutedFullnames = discovery.comments
      .filter((c) => c.sendReplies === false)
      .map((c) => c.fullname);
    const postMuted = Boolean(discovery.post.isPostAuthor && discovery.post.sendReplies === false);

    let record = await getMutedPost(discovery.post.postId);
    if (mutedFullnames.length > 0 || postMuted || record) {
      record = await saveMutedPost({
        postId: discovery.post.postId,
        fullname: discovery.post.fullname,
        title: discovery.post.title,
        subreddit: discovery.post.subreddit,
        permalink: discovery.post.permalink,
        isPostAuthor: discovery.post.isPostAuthor,
        mutedFullnames: Array.from(new Set([...(record?.mutedFullnames || []), ...mutedFullnames])),
        mutedCount: Array.from(new Set([...(record?.mutedFullnames || []), ...mutedFullnames])).length,
        postMuted,
        hideInNotifications: true,
        lastMutedAt: record?.lastMutedAt || Date.now(),
      });
      const mutedPosts = await getMutedPosts();
      await broadcastToRedditTabs({ type: 'RPM_MUTED_POSTS_UPDATED', mutedPosts });
    }

    return {
      ok: true,
      post: discovery.post,
      discoveredCount: discovery.comments.length,
      skippedAlreadyMuted,
      batch: { total: 0, succeeded: 0, failed: 0, results: [] },
      record,
      message: discovery.comments.length === 0
        ? 'No comments by you were found on this post.'
        : 'All discovered comments are already muted.',
    };
  }

  const settings = await getSettings();
  const batch = await setReplyNotificationsBatch({
    fullnames: targets,
    enabled: false,
    modhash: auth.modhash,
    baseOrigin: auth.baseOrigin,
    delayMs: settings.requestDelayMs,
    transport,
    fallbackTransport,
    onProgress: (progress) => {
      broadcastProgress({ requestId, stage: 'mutate', enabled: false, ...progress }, tabId);
    },
  });

  const { record, mutedPosts } = await persistMuteOutcome({
    post: discovery.post,
    enabled: false,
    batch,
    hideInNotifications: true,
  });

  return {
    ok: true,
    post: discovery.post,
    discoveredCount: discovery.comments.length,
    skippedAlreadyMuted,
    batch,
    record,
    mutedPosts,
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string' || !message.type.startsWith('RPM_')) {
    return false;
  }

  // Ignore messages intended for the popup/content listeners
  if (
    message.type === 'RPM_PROGRESS' ||
    message.type === 'RPM_MUTED_POSTS_UPDATED' ||
    message.type === 'RPM_SETTINGS_UPDATED' ||
    message.type === 'RPM_PROXY_FETCH' ||
    message.type === 'RPM_COLLECT_DOM_COMMENTS'
  ) {
    return false;
  }

  (async () => {
    try {
      switch (message.type) {
        case 'RPM_GET_AUTH':
          sendResponse(await handleGetAuth(message));
          return;

        case 'RPM_GET_STATE': {
          const [settings, mutedPosts] = await Promise.all([getSettings(), getMutedPosts()]);
          sendResponse({ ok: true, settings, mutedPosts });
          return;
        }

        case 'RPM_UPDATE_SETTINGS': {
          const settings = await saveSettings(message.settings || {});
          await broadcastToRedditTabs({ type: 'RPM_SETTINGS_UPDATED', settings });
          sendResponse({ ok: true, settings });
          return;
        }

        case 'RPM_UPDATE_MUTED_POST': {
          const record = await updateMutedPost(message.postId, message.patch || {});
          const mutedPosts = await getMutedPosts();
          await broadcastToRedditTabs({ type: 'RPM_MUTED_POSTS_UPDATED', mutedPosts });
          sendResponse({ ok: true, record, mutedPosts });
          return;
        }

        case 'RPM_REMOVE_MUTED_POST': {
          const removed = await removeMutedPost(message.postId);
          const mutedPosts = await getMutedPosts();
          await broadcastToRedditTabs({ type: 'RPM_MUTED_POSTS_UPDATED', mutedPosts });
          sendResponse({ ok: true, removed, mutedPosts });
          return;
        }

        case 'RPM_SCAN_POST':
          sendResponse(await handleScanPost(message, sender));
          return;

        case 'RPM_SET_NOTIFICATIONS':
          sendResponse(await handleSetNotifications(message, sender));
          return;

        case 'RPM_QUICK_MUTE_POST':
          sendResponse(await handleQuickMutePost(message, sender));
          return;

        default:
          sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  return true;
});
