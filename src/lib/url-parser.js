const REDDIT_HOST_RE = /^(?:[a-z0-9-]+\.)*reddit\.com$/i;
const REDD_IT_HOST_RE = /^(?:www\.)?redd\.it$/i;
const BASE36_ID_RE = /^[a-z0-9]{5,10}$/i;
const FULLNAME_POST_RE = /^t3_([a-z0-9]{5,10})$/i;

const SHARE_LINK_RE = /^\/(?:r|u|user)\/([^/]+)\/s\/([a-z0-9_-]+)\/?$/i;
const SUB_COMMENTS_RE = /^\/r\/([^/]+)\/comments\/([a-z0-9]{5,10})(?:\/([^/]*)(?:\/([a-z0-9]{5,10}))?)?/i;
const USER_COMMENTS_RE = /^\/(?:u|user)\/([^/]+)\/comments\/([a-z0-9]{5,10})(?:\/([^/]*)(?:\/([a-z0-9]{5,10}))?)?/i;
const BARE_COMMENTS_RE = /^\/comments\/([a-z0-9]{5,10})(?:\/([^/]*)(?:\/([a-z0-9]{5,10}))?)?/i;
const GALLERY_RE = /^\/gallery\/([a-z0-9]{5,10})(?:\/|$)/i;
const REDD_IT_PATH_RE = /^\/([a-z0-9]{5,10})(?:\/|$)/i;
const NOTIFICATIONS_PATH_RE = /^\/(?:notifications(?:\/|$)|message\/(?:inbox|unread|comments|selfreply|mentions|messages)(?:\/|$))/i;

function normalizeInputToUrl(raw) {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return new URL(trimmed);
  }
  if (/^(?:[a-z0-9-]+\.)*reddit\.com\//i.test(trimmed) || /^(?:www\.)?redd\.it\//i.test(trimmed)) {
    return new URL(`https://${trimmed}`);
  }
  if (trimmed.startsWith('/')) {
    return new URL(`https://www.reddit.com${trimmed}`);
  }
  return null;
}

function buildPostResult(postId, subreddit = null, commentId = null) {
  const normalizedPostId = postId.toLowerCase();
  const normalizedCommentId = commentId ? commentId.toLowerCase() : null;
  const canonicalUrl = subreddit
    ? `https://www.reddit.com/r/${subreddit}/comments/${normalizedPostId}/`
    : `https://www.reddit.com/comments/${normalizedPostId}/`;

  return {
    postId: normalizedPostId,
    fullname: `t3_${normalizedPostId}`,
    commentId: normalizedCommentId,
    subreddit: subreddit || null,
    isShareLink: false,
    shareUrl: null,
    canonicalUrl,
  };
}

/**
 * Parse a Reddit post URL, mobile share link, fullname (t3_...), or bare post ID.
 * Returns null if the input does not represent a Reddit post.
 */
export function parseRedditPostUrl(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const fullnameMatch = trimmed.match(FULLNAME_POST_RE);
  if (fullnameMatch) {
    return buildPostResult(fullnameMatch[1]);
  }

  if (BASE36_ID_RE.test(trimmed)) {
    return buildPostResult(trimmed);
  }

  let parsedUrl;
  try {
    parsedUrl = normalizeInputToUrl(trimmed);
  } catch {
    return null;
  }
  if (!parsedUrl) return null;

  const hostname = parsedUrl.hostname.toLowerCase();
  const pathname = parsedUrl.pathname;

  if (REDD_IT_HOST_RE.test(hostname)) {
    const match = pathname.match(REDD_IT_PATH_RE);
    if (!match) return null;
    return buildPostResult(match[1]);
  }

  if (!REDDIT_HOST_RE.test(hostname)) {
    return null;
  }

  const shareMatch = pathname.match(SHARE_LINK_RE);
  if (shareMatch) {
    const shareUrl = `https://www.reddit.com${pathname}`;
    return {
      postId: null,
      fullname: null,
      commentId: null,
      subreddit: shareMatch[1] || null,
      isShareLink: true,
      shareUrl,
      canonicalUrl: null,
    };
  }

  const subMatch = pathname.match(SUB_COMMENTS_RE);
  if (subMatch) {
    return buildPostResult(subMatch[2], subMatch[1], subMatch[4] || null);
  }

  const userMatch = pathname.match(USER_COMMENTS_RE);
  if (userMatch) {
    return buildPostResult(userMatch[2], `u_${userMatch[1]}`, userMatch[4] || null);
  }

  const bareMatch = pathname.match(BARE_COMMENTS_RE);
  if (bareMatch) {
    return buildPostResult(bareMatch[1], null, bareMatch[3] || null);
  }

  const galleryMatch = pathname.match(GALLERY_RE);
  if (galleryMatch) {
    return buildPostResult(galleryMatch[1]);
  }

  return null;
}

/**
 * Extract just the base36 post ID from an href or relative Reddit path.
 */
export function extractPostIdFromHref(href) {
  if (typeof href !== 'string' || !href.trim()) return null;
  const trimmed = href.trim();
  // Avoid treating bare arbitrary strings inside href parsing as post IDs
  if (!trimmed.includes('/') && !trimmed.toLowerCase().startsWith('t3_')) {
    return null;
  }
  const parsed = parseRedditPostUrl(trimmed);
  return parsed && parsed.postId ? parsed.postId : null;
}

/**
 * Return true if the URL points directly to a Reddit post page (not a share link or bare ID).
 */
export function isRedditPostUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  if (!url.includes('/') && !/^https?:/i.test(url)) return false;
  const parsed = parseRedditPostUrl(url);
  return Boolean(parsed && !parsed.isShareLink && parsed.postId);
}

/**
 * Return true if the URL is Reddit's notifications feed or message inbox views.
 */
export function isRedditNotificationsUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  let parsedUrl;
  try {
    parsedUrl = normalizeInputToUrl(url);
  } catch {
    return false;
  }
  if (!parsedUrl) return false;
  if (!REDDIT_HOST_RE.test(parsedUrl.hostname.toLowerCase())) return false;
  return NOTIFICATIONS_PATH_RE.test(parsedUrl.pathname);
}
