import { parseRedditPostUrl } from './url-parser.js';

export const PRIMARY_ORIGIN = 'https://www.reddit.com';
export const FALLBACK_ORIGIN = 'https://old.reddit.com';

const DEFAULT_HEADERS = {
  Accept: 'application/json, text/plain, */*',
};

function defaultSleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getHeader(headers, name) {
  if (!headers) return null;
  const target = name.toLowerCase();
  if (typeof headers.get === 'function') {
    return headers.get(name) ?? headers.get(target);
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

function serializeHeaders(headers) {
  const result = {};
  if (!headers) return result;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value, key) => {
      result[key.toLowerCase()] = value;
    });
    return result;
  }
  for (const [key, value] of Object.entries(headers)) {
    result[key.toLowerCase()] = value;
  }
  return result;
}

function resolveUrlForOrigin(urlOrPath, origin = PRIMARY_ORIGIN) {
  if (/^https?:\/\//i.test(urlOrPath)) {
    return urlOrPath;
  }
  const normalizedPath = urlOrPath.startsWith('/') ? urlOrPath : `/${urlOrPath}`;
  return `${origin}${normalizedPath}`;
}

export function createOriginTransport(origin = PRIMARY_ORIGIN, fetchImpl = globalThis.fetch) {
  return async function originTransport(urlOrPath, options = {}) {
    const url = resolveUrlForOrigin(urlOrPath, origin);
    const response = await fetchImpl(url, {
      method: options.method || 'GET',
      headers: {
        ...DEFAULT_HEADERS,
        ...(options.headers || {}),
      },
      body: options.body,
      credentials: 'include',
      redirect: options.redirect || 'follow',
    });
    const text = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      url: response.url || url,
      text,
      headers: serializeHeaders(response.headers),
    };
  };
}

export const defaultTransport = createOriginTransport(PRIMARY_ORIGIN);

function parseJsonSafe(text) {
  if (!text || !text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function normalizeFullname(id, prefix) {
  const raw = String(id || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith(`${prefix}_`)) return raw;
  return `${prefix}_${raw}`;
}

function makeCommentSnippet(body, maxLen = 180) {
  if (!body || typeof body !== 'string') return '';
  const collapsed = body.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1)}…`;
}

function normalizeCommentData(data, source) {
  if (!data) return null;
  const rawId = data.name || data.fullname || data.id || '';
  const fullname = normalizeFullname(rawId, 't1');
  if (!fullname || fullname === 't1_') return null;
  const id = fullname.slice(3);

  const permalink = data.permalink
    ? (data.permalink.startsWith('http') ? data.permalink : `${PRIMARY_ORIGIN}${data.permalink}`)
    : null;

  const rawCreated = data.created_utc ?? data.createdUtc;
  const createdUtc = typeof rawCreated === 'number' && Number.isFinite(rawCreated) ? rawCreated : null;
  const rawParentId = data.parent_id ?? data.parentId;
  const rawLinkId = data.link_id ?? data.linkId;

  return {
    id,
    fullname,
    parentId: rawParentId ? String(rawParentId).toLowerCase() : null,
    linkId: rawLinkId ? String(rawLinkId).toLowerCase() : null,
    author: data.author || null,
    body: typeof data.body === 'string' ? data.body : (typeof data.snippet === 'string' ? data.snippet : ''),
    snippet: makeCommentSnippet(data.body || data.snippet || ''),
    createdUtc,
    score: typeof data.score === 'number' && Number.isFinite(data.score) ? data.score : null,
    sendReplies: typeof data.send_replies === 'boolean' ? data.send_replies : (typeof data.sendReplies === 'boolean' ? data.sendReplies : null),
    permalink,
    sources: source ? [source] : [],
  };
}

function collectTreeComments(children, targetUsernameLower, out) {
  if (!Array.isArray(children)) return;
  for (const child of children) {
    if (!child || child.kind !== 't1' || !child.data) continue;
    const data = child.data;
    if (data.author && data.author.toLowerCase() === targetUsernameLower) {
      const normalized = normalizeCommentData(data, 'tree');
      if (normalized) out.push(normalized);
    }
    if (data.replies && typeof data.replies === 'object' && data.replies.data && Array.isArray(data.replies.data.children)) {
      collectTreeComments(data.replies.data.children, targetUsernameLower, out);
    }
  }
}

/**
 * Resolve a Reddit mobile share link (/s/...) by following its redirect.
 */
export async function resolveShareLink(shareUrl, transport = defaultTransport) {
  const response = await transport(shareUrl, { method: 'GET', redirect: 'follow' });
  if (response.url) {
    const parsed = parseRedditPostUrl(response.url);
    if (parsed && !parsed.isShareLink && parsed.postId) {
      return parsed;
    }
  }
  // Fallback: check Location header if custom transport didn't follow redirect
  const location = getHeader(response.headers, 'location');
  if (location) {
    const parsedLoc = parseRedditPostUrl(location);
    if (parsedLoc && !parsedLoc.isShareLink && parsedLoc.postId) {
      return parsedLoc;
    }
  }
  throw new Error(`Could not resolve Reddit share link (HTTP ${response.status || 'unknown'}).`);
}

/**
 * Fetch logged-in user identity and modhash CSRF token.
 */
export async function fetchAuthContext(transport = defaultTransport, fallbackTransport = null) {
  const response = await transport('/api/me.json', { method: 'GET' });
  let baseOrigin = PRIMARY_ORIGIN;
  if (response.url) {
    try {
      baseOrigin = new URL(response.url).origin;
    } catch {
      baseOrigin = PRIMARY_ORIGIN;
    }
  }

  let data = parseJsonSafe(response.text);
  let username = data && data.data && typeof data.data.name === 'string' && data.data.name
    ? data.data.name
    : null;
  let modhash = data && data.data && typeof data.data.modhash === 'string'
    ? data.data.modhash
    : '';

  if (!response.ok || (!username && fallbackTransport)) {
    const fb = fallbackTransport || createOriginTransport(FALLBACK_ORIGIN);
    if (fallbackTransport || baseOrigin !== FALLBACK_ORIGIN) {
      try {
        const fbRes = await fb(fallbackTransport ? '/api/me.json' : `${FALLBACK_ORIGIN}/api/me.json`, { method: 'GET' });
        const fbData = parseJsonSafe(fbRes.text);
        if (fbRes.ok && fbData && fbData.data && fbData.data.name) {
          username = fbData.data.name;
          if (typeof fbData.data.modhash === 'string' && fbData.data.modhash) {
            modhash = fbData.data.modhash;
            baseOrigin = FALLBACK_ORIGIN;
          }
          data = fbData;
        }
      } catch {
        // Keep primary result
      }
    }
  }

  // Logged in on www.reddit.com, but modhash is empty/missing: try old.reddit.com for CSRF modhash
  if (username && !modhash && baseOrigin !== FALLBACK_ORIGIN) {
    try {
      const fb = fallbackTransport || createOriginTransport(FALLBACK_ORIGIN);
      const target = fallbackTransport ? '/api/me.json' : `${FALLBACK_ORIGIN}/api/me.json`;
      const fbRes = await fb(target, { method: 'GET' });
      const fbData = parseJsonSafe(fbRes.text);
      if (fbRes.ok && fbData && fbData.data && typeof fbData.data.modhash === 'string' && fbData.data.modhash) {
        modhash = fbData.data.modhash;
      }
    } catch {
      // Leave modhash empty; caller may still succeed via same-origin session or report error
    }
  }

  return {
    loggedIn: Boolean(username),
    username,
    modhash,
    baseOrigin,
  };
}

/**
 * Fetch a post's metadata and recursively walk its loaded comment tree for the user's comments.
 */
export async function fetchPostAndTreeComments(postId, username, transport = defaultTransport, fallbackTransport = null) {
  const cleanPostId = String(postId || '').replace(/^t3_/i, '').toLowerCase();
  const path = `/comments/${encodeURIComponent(cleanPostId)}.json?limit=500&depth=10&raw_json=1`;

  let response = await transport(path, { method: 'GET' });
  let listing = response.ok ? parseJsonSafe(response.text) : null;

  if ((!response.ok || !Array.isArray(listing) || listing.length < 2) && fallbackTransport) {
    const fbRes = await fallbackTransport(path, { method: 'GET' });
    const fbListing = fbRes.ok ? parseJsonSafe(fbRes.text) : null;
    if (fbRes.ok && Array.isArray(fbListing) && fbListing.length >= 2) {
      response = fbRes;
      listing = fbListing;
    }
  }

  if (!response.ok) {
    throw new Error(`Failed to fetch post ${cleanPostId} (HTTP ${response.status} ${response.statusText || ''}).`.trim());
  }
  if (!Array.isArray(listing) || listing.length < 2) {
    throw new Error(`Unexpected response format while loading post ${cleanPostId}.`);
  }

  const postData = listing[0]?.data?.children?.[0]?.data;
  if (!postData) {
    throw new Error(`Post ${cleanPostId} was not found.`);
  }

  const userLower = username ? username.toLowerCase() : null;
  const postAuthor = postData.author || null;
  const isPostAuthor = Boolean(userLower && postAuthor && postAuthor.toLowerCase() === userLower);
  const permalink = postData.permalink
    ? (postData.permalink.startsWith('http') ? postData.permalink : `${PRIMARY_ORIGIN}${postData.permalink}`)
    : `${PRIMARY_ORIGIN}/comments/${cleanPostId}/`;

  const post = {
    postId: cleanPostId,
    fullname: normalizeFullname(postData.name || cleanPostId, 't3'),
    title: postData.title || `Post ${cleanPostId}`,
    subreddit: postData.subreddit || null,
    author: postAuthor,
    createdUtc: typeof postData.created_utc === 'number' && Number.isFinite(postData.created_utc) ? postData.created_utc : null,
    permalink,
    numComments: typeof postData.num_comments === 'number' ? postData.num_comments : 0,
    sendReplies: typeof postData.send_replies === 'boolean' ? postData.send_replies : null,
    isPostAuthor,
  };

  const comments = [];
  if (userLower) {
    collectTreeComments(listing[1]?.data?.children, userLower, comments);
  }

  return { post, comments };
}

/**
 * Scan the user's own comment history for comments belonging to postId.
 * Stops early once a page reaches comments older than postCreatedUtc - 60s.
 */
export async function fetchUserHistoryCommentsForPost({
  postId,
  username,
  postCreatedUtc = null,
  maxPages = 10,
  pageDelayMs = 200,
  onProgress = null,
  transport = defaultTransport,
  fallbackTransport = null,
  sleepFn = defaultSleep,
}) {
  const cleanPostId = String(postId || '').replace(/^t3_/i, '').toLowerCase();
  const targetLinkId = `t3_${cleanPostId}`;
  const comments = [];
  let after = null;
  let pagesScanned = 0;
  let reachedPostCreation = false;
  let activeTransport = transport;

  while (pagesScanned < maxPages) {
    const query = new URLSearchParams({
      sort: 'new',
      limit: '100',
      raw_json: '1',
    });
    if (after) query.set('after', after);

    const path = `/user/${encodeURIComponent(username)}/comments.json?${query.toString()}`;
    let response = await activeTransport(path, { method: 'GET' });
    let payload = response.ok ? parseJsonSafe(response.text) : null;

    if ((!response.ok || !payload?.data) && pagesScanned === 0 && fallbackTransport && activeTransport !== fallbackTransport) {
      const fbRes = await fallbackTransport(path, { method: 'GET' });
      const fbPayload = fbRes.ok ? parseJsonSafe(fbRes.text) : null;
      if (fbRes.ok && fbPayload?.data) {
        activeTransport = fallbackTransport;
        response = fbRes;
        payload = fbPayload;
      }
    }

    if (!response.ok || !payload?.data) {
      throw new Error(`Failed to fetch comment history page ${pagesScanned + 1} (HTTP ${response.status}).`);
    }

    pagesScanned += 1;
    const children = Array.isArray(payload.data.children) ? payload.data.children : [];
    if (children.length === 0) {
      after = null;
      reachedPostCreation = true;
      break;
    }

    let oldestCreatedUtc = Infinity;
    for (const child of children) {
      if (!child || child.kind !== 't1' || !child.data) continue;
      const data = child.data;
      if (typeof data.created_utc === 'number' && Number.isFinite(data.created_utc)) {
        if (data.created_utc < oldestCreatedUtc) {
          oldestCreatedUtc = data.created_utc;
        }
      }
      if (String(data.link_id || '').toLowerCase() === targetLinkId) {
        const normalized = normalizeCommentData(data, 'history');
        if (normalized) comments.push(normalized);
      }
    }

    if (typeof onProgress === 'function') {
      onProgress({
        phase: 'history',
        pagesScanned,
        maxPages,
        foundInHistory: comments.length,
      });
    }

    if (typeof postCreatedUtc === 'number' && Number.isFinite(postCreatedUtc) && oldestCreatedUtc < postCreatedUtc - 60) {
      reachedPostCreation = true;
      after = payload.data.after || null;
      break;
    }

    after = payload.data.after || null;
    if (!after) {
      reachedPostCreation = true;
      break;
    }

    if (pagesScanned < maxPages && pageDelayMs > 0) {
      await sleepFn(pageDelayMs);
    }
  }

  return {
    comments,
    pagesScanned,
    reachedPostCreation,
    hitPageLimit: !reachedPostCreation && Boolean(after) && pagesScanned >= maxPages,
  };
}

/**
 * Deduplicate and merge comments from tree, history, and DOM sources.
 * Sorts newest-first by createdUtc.
 */
export function mergeDiscoveredComments(...commentLists) {
  const byFullname = new Map();

  for (const list of commentLists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw) continue;
      const normalized = raw.fullname && raw.sources
        ? {
            ...raw,
            fullname: normalizeFullname(raw.fullname, 't1'),
            id: normalizeFullname(raw.fullname, 't1').slice(3),
            sources: [...raw.sources],
          }
        : normalizeCommentData(raw, raw.source || 'dom');

      if (!normalized || !normalized.fullname) continue;

      const existing = byFullname.get(normalized.fullname);
      if (!existing) {
        byFullname.set(normalized.fullname, normalized);
        continue;
      }

      const mergedSources = Array.from(new Set([...existing.sources, ...normalized.sources]));
      const mergedBody = normalized.body && normalized.body.length > (existing.body || '').length
        ? normalized.body
        : existing.body;

      byFullname.set(normalized.fullname, {
        ...existing,
        parentId: existing.parentId || normalized.parentId,
        linkId: existing.linkId || normalized.linkId,
        author: existing.author || normalized.author,
        body: mergedBody || '',
        snippet: makeCommentSnippet(mergedBody || existing.snippet || normalized.snippet || ''),
        createdUtc: typeof existing.createdUtc === 'number' ? existing.createdUtc : normalized.createdUtc,
        score: typeof existing.score === 'number' ? existing.score : normalized.score,
        sendReplies: typeof existing.sendReplies === 'boolean'
          ? existing.sendReplies
          : (typeof normalized.sendReplies === 'boolean' ? normalized.sendReplies : null),
        permalink: existing.permalink || normalized.permalink,
        sources: mergedSources,
      });
    }
  }

  return Array.from(byFullname.values()).sort((a, b) => {
    const ta = typeof a.createdUtc === 'number' ? a.createdUtc : -1;
    const tb = typeof b.createdUtc === 'number' ? b.createdUtc : -1;
    if (tb !== ta) return tb - ta;
    return a.fullname.localeCompare(b.fullname);
  });
}

/**
 * Full multi-source discovery: thread comment tree + user comment history + DOM comments.
 */
export async function discoverUserCommentsOnPost({
  postId,
  username,
  domComments = [],
  maxPages = 10,
  pageDelayMs = 200,
  onProgress = null,
  transport = defaultTransport,
  fallbackTransport = null,
  sleepFn = defaultSleep,
}) {
  if (!username) {
    throw new Error('You must be signed in to Reddit to find your comments.');
  }

  if (typeof onProgress === 'function') {
    onProgress({ phase: 'tree', message: 'Scanning post comment tree...' });
  }

  const { post, comments: treeComments } = await fetchPostAndTreeComments(
    postId,
    username,
    transport,
    fallbackTransport,
  );

  let historyScan = {
    comments: [],
    pagesScanned: 0,
    reachedPostCreation: false,
    hitPageLimit: false,
    error: null,
  };

  if (typeof onProgress === 'function') {
    onProgress({
      phase: 'history',
      message: 'Checking your comment history for collapsed/older replies...',
      pagesScanned: 0,
      maxPages,
    });
  }

  try {
    historyScan = {
      ...(await fetchUserHistoryCommentsForPost({
        postId: post.postId,
        username,
        postCreatedUtc: post.createdUtc,
        maxPages,
        pageDelayMs,
        onProgress,
        transport,
        fallbackTransport,
        sleepFn,
      })),
      error: null,
    };
  } catch (err) {
    historyScan.error = err instanceof Error ? err.message : String(err);
  }

  const normalizedDom = (Array.isArray(domComments) ? domComments : [])
    .filter((c) => {
      if (!c) return false;
      if (c.author && c.author.toLowerCase() !== username.toLowerCase()) return false;
      return true;
    })
    .map((c) => normalizeCommentData(c, 'dom'))
    .filter(Boolean);

  const comments = mergeDiscoveredComments(treeComments, historyScan.comments, normalizedDom);

  return {
    post,
    comments,
    historyScan: {
      pagesScanned: historyScan.pagesScanned,
      reachedPostCreation: historyScan.reachedPostCreation,
      hitPageLimit: historyScan.hitPageLimit,
      historyMatches: historyScan.comments.length,
      treeMatches: treeComments.length,
      domMatches: normalizedDom.length,
      error: historyScan.error,
    },
  };
}

function parseSendRepliesResponse(response) {
  if (!response.ok) {
    return { ok: false, error: `HTTP ${response.status} ${response.statusText || ''}`.trim() };
  }

  const raw = (response.text || '').trim();
  if (!raw || raw === '{}') {
    return { ok: true, error: null };
  }

  const parsed = parseJsonSafe(raw);
  if (parsed === null) {
    if (/<html|<!doctype/i.test(raw)) {
      return { ok: false, error: 'Reddit returned an HTML page instead of JSON (check login session).' };
    }
    return { ok: true, error: null };
  }

  const errors = parsed?.json?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    const formatted = errors
      .map((entry) => (Array.isArray(entry) ? entry.slice(0, 2).join(': ') : String(entry)))
      .join('; ');
    return { ok: false, error: formatted };
  }

  return { ok: true, error: null };
}

function buildSendRepliesRequest(fullname, enabled, modhash) {
  const params = new URLSearchParams({
    id: fullname,
    state: String(Boolean(enabled)),
    api_type: 'json',
  });
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    Accept: 'application/json',
  };
  if (modhash) {
    params.set('uh', modhash);
    headers['X-Modhash'] = modhash;
  }
  return { headers, body: params.toString() };
}

function parseRetryAfterMs(headers, attempt, retryBaseMs) {
  const raw = getHeader(headers, 'retry-after');
  if (raw !== null && raw !== undefined && raw !== '') {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, 30000);
    }
  }
  return retryBaseMs * Math.pow(2, attempt);
}

/**
 * Enable or disable inbox reply notifications for one post (t3_...) or comment (t1_...).
 */
export async function setItemReplyNotifications({
  fullname,
  enabled,
  modhash = '',
  baseOrigin = PRIMARY_ORIGIN,
  transport = defaultTransport,
  fallbackTransport = null,
  maxRetries = 2,
  retryBaseMs = 500,
  sleepFn = defaultSleep,
}) {
  const targetId = String(fullname || '').trim().toLowerCase();
  const useRelativePath = '/api/sendreplies';

  const sendWithTransport = async (tx, token, overridePath = useRelativePath) => {
    const req = buildSendRepliesRequest(targetId, enabled, token);
    let lastRes = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      lastRes = await tx(overridePath, {
        method: 'POST',
        headers: req.headers,
        body: req.body,
      });

      if (lastRes.status === 429 && attempt < maxRetries) {
        const waitMs = parseRetryAfterMs(lastRes.headers, attempt, retryBaseMs);
        await sleepFn(waitMs);
        continue;
      }
      break;
    }

    return lastRes;
  };

  try {
    let response = await sendWithTransport(transport, modhash, useRelativePath);
    let outcome = parseSendRepliesResponse(response);
    let usedFallback = false;

    if (!outcome.ok && (response.status === 403 || response.status === 404) && fallbackTransport && baseOrigin !== FALLBACK_ORIGIN) {
      usedFallback = true;
      let fbModhash = modhash;
      try {
        const meRes = await fallbackTransport('/api/me.json', { method: 'GET' });
        const meData = parseJsonSafe(meRes.text);
        if (meRes.ok && meData?.data?.modhash) {
          fbModhash = meData.data.modhash;
        }
      } catch {
        // Proceed with existing modhash
      }

      response = await sendWithTransport(fallbackTransport, fbModhash, '/api/sendreplies');
      outcome = parseSendRepliesResponse(response);
    }

    return {
      ok: outcome.ok,
      fullname: targetId,
      status: response.status,
      usedFallback,
      error: outcome.error,
    };
  } catch (err) {
    return {
      ok: false,
      fullname: targetId,
      status: 0,
      usedFallback: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Sequentially enable/disable reply notifications for a list of fullnames with pacing.
 */
export async function setReplyNotificationsBatch({
  fullnames,
  enabled,
  modhash = '',
  baseOrigin = PRIMARY_ORIGIN,
  delayMs = 350,
  onProgress = null,
  transport = defaultTransport,
  fallbackTransport = null,
  maxRetries = 2,
  retryBaseMs = 500,
  sleepFn = defaultSleep,
}) {
  const uniqueFullnames = Array.from(
    new Set((Array.isArray(fullnames) ? fullnames : []).map((f) => String(f || '').trim().toLowerCase()).filter(Boolean)),
  );
  const total = uniqueFullnames.length;
  const results = [];
  let succeeded = 0;
  let failed = 0;

  for (let i = 0; i < total; i++) {
    const fullname = uniqueFullnames[i];
    const result = await setItemReplyNotifications({
      fullname,
      enabled,
      modhash,
      baseOrigin,
      transport,
      fallbackTransport,
      maxRetries,
      retryBaseMs,
      sleepFn,
    });

    results.push(result);
    if (result.ok) {
      succeeded += 1;
    } else {
      failed += 1;
    }

    if (typeof onProgress === 'function') {
      onProgress({
        completed: i + 1,
        total,
        currentFullname: fullname,
        succeeded,
        failed,
        lastResult: result,
      });
    }

    if (i < total - 1 && delayMs > 0) {
      await sleepFn(delayMs);
    }
  }

  return {
    total,
    succeeded,
    failed,
    results,
  };
}
