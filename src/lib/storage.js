export const DEFAULT_SETTINGS = {
  showFloatingButton: true,
  enhanceNotificationsPage: true,
  hideMutedInNotifications: true,
  requestDelayMs: 350,
};

const SETTINGS_KEY = 'settings';
const MUTED_POSTS_KEY = 'mutedPosts';

function getStorageArea() {
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    return chrome.storage.local;
  }
  throw new Error('chrome.storage.local is not available');
}

function normalizePostId(postId) {
  return String(postId || '').replace(/^t3_/i, '').toLowerCase();
}

export async function getSettings() {
  const area = getStorageArea();
  const data = await area.get(SETTINGS_KEY);
  return {
    ...DEFAULT_SETTINGS,
    ...(data[SETTINGS_KEY] || {}),
  };
}

export async function saveSettings(partial) {
  const area = getStorageArea();
  const current = await getSettings();
  const next = {
    ...current,
    ...(partial || {}),
  };
  await area.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function getMutedPosts() {
  const area = getStorageArea();
  const data = await area.get(MUTED_POSTS_KEY);
  return data[MUTED_POSTS_KEY] && typeof data[MUTED_POSTS_KEY] === 'object'
    ? data[MUTED_POSTS_KEY]
    : {};
}

export async function getMutedPost(postId) {
  const key = normalizePostId(postId);
  if (!key) return null;
  const posts = await getMutedPosts();
  return posts[key] || null;
}

export async function saveMutedPost(record) {
  if (!record || !record.postId) {
    throw new Error('Muted post record must include postId');
  }
  const key = normalizePostId(record.postId);
  const area = getStorageArea();
  const posts = await getMutedPosts();
  const normalized = {
    ...record,
    postId: key,
    fullname: record.fullname || `t3_${key}`,
    updatedAt: Date.now(),
  };
  posts[key] = normalized;
  await area.set({ [MUTED_POSTS_KEY]: posts });
  return normalized;
}

export async function updateMutedPost(postId, patch) {
  const key = normalizePostId(postId);
  if (!key) return null;
  const area = getStorageArea();
  const posts = await getMutedPosts();
  if (!posts[key]) return null;
  posts[key] = {
    ...posts[key],
    ...(patch || {}),
    postId: key,
    updatedAt: Date.now(),
  };
  await area.set({ [MUTED_POSTS_KEY]: posts });
  return posts[key];
}

export async function removeMutedPost(postId) {
  const key = normalizePostId(postId);
  if (!key) return false;
  const area = getStorageArea();
  const posts = await getMutedPosts();
  if (!posts[key]) return false;
  delete posts[key];
  await area.set({ [MUTED_POSTS_KEY]: posts });
  return true;
}
