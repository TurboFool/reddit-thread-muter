import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  setItemReplyNotifications,
  setReplyNotificationsBatch,
} from '../src/lib/reddit-api.js';

describe('setItemReplyNotifications', () => {
  it('sends expected form payload and X-Modhash header and treats {} as success', async () => {
    let captured = null;
    const transport = async (path, options) => {
      captured = { path, options };
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url: 'https://www.reddit.com/api/sendreplies',
        text: '{}',
        headers: {},
      };
    };

    const res = await setItemReplyNotifications({
      fullname: 't1_abc123',
      enabled: false,
      modhash: 'mh_secret',
      transport,
      sleepFn: async () => {},
    });

    assert.equal(res.ok, true);
    assert.equal(res.usedFallback, false);
    assert.equal(captured.path, '/api/sendreplies');
    assert.equal(captured.options.method, 'POST');
    assert.equal(captured.options.headers['X-Modhash'], 'mh_secret');
    assert.match(captured.options.headers['Content-Type'], /application\/x-www-form-urlencoded/);

    const body = new URLSearchParams(captured.options.body);
    assert.equal(body.get('id'), 't1_abc123');
    assert.equal(body.get('state'), 'false');
    assert.equal(body.get('api_type'), 'json');
    assert.equal(body.get('uh'), 'mh_secret');
  });

  it('reports Reddit json.errors and HTML login pages as failures', async () => {
    const apiErr = await setItemReplyNotifications({
      fullname: 't1_bad',
      enabled: false,
      transport: async () => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        url: 'https://www.reddit.com/api/sendreplies',
        text: JSON.stringify({ json: { errors: [['USER_REQUIRED', 'Please log in']] } }),
        headers: {},
      }),
    });
    assert.equal(apiErr.ok, false);
    assert.match(apiErr.error, /USER_REQUIRED/);

    const htmlErr = await setItemReplyNotifications({
      fullname: 't1_html',
      enabled: false,
      transport: async () => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        url: 'https://www.reddit.com/login',
        text: '<!DOCTYPE html><html><body>Login</body></html>',
        headers: {},
      }),
    });
    assert.equal(htmlErr.ok, false);
    assert.match(htmlErr.error, /HTML/i);
  });

  it('falls back to old.reddit.com on 403/404 and refreshes modhash', async () => {
    const fallbackCalls = [];
    const primary = async () => ({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      url: 'https://www.reddit.com/api/sendreplies',
      text: 'Forbidden',
      headers: {},
    });
    const fallback = async (path, options) => {
      fallbackCalls.push({ path, options });
      if (path === '/api/me.json') {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          url: 'https://old.reddit.com/api/me.json',
          text: JSON.stringify({ data: { name: 'u1', modhash: 'fresh-old-mh' } }),
          headers: {},
        };
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url: 'https://old.reddit.com/api/sendreplies',
        text: '',
        headers: {},
      };
    };

    const res = await setItemReplyNotifications({
      fullname: 't1_fb1',
      enabled: false,
      modhash: '',
      baseOrigin: 'https://www.reddit.com',
      transport: primary,
      fallbackTransport: fallback,
      sleepFn: async () => {},
    });

    assert.equal(res.ok, true);
    assert.equal(res.usedFallback, true);
    assert.equal(fallbackCalls.length, 2);
    assert.equal(fallbackCalls[0].path, '/api/me.json');
    assert.equal(fallbackCalls[1].path, '/api/sendreplies');
    assert.equal(fallbackCalls[1].options.headers['X-Modhash'], 'fresh-old-mh');
  });

  it('retries HTTP 429 using Retry-After header', async () => {
    let attempts = 0;
    const sleeps = [];
    const res = await setItemReplyNotifications({
      fullname: 't1_rl',
      enabled: false,
      maxRetries: 2,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      transport: async () => {
        attempts += 1;
        if (attempts === 1) {
          return {
            ok: false,
            status: 429,
            statusText: 'Too Many Requests',
            url: 'https://www.reddit.com/api/sendreplies',
            text: 'Rate limited',
            headers: { 'Retry-After': '1' },
          };
        }
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          url: 'https://www.reddit.com/api/sendreplies',
          text: JSON.stringify({ json: { errors: [] } }),
          headers: {},
        };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(attempts, 2);
    assert.deepEqual(sleeps, [1000]);
  });
});

describe('setReplyNotificationsBatch', () => {
  it('processes sequentially, reports progress, and continues after individual errors', async () => {
    const progressEvents = [];
    const sleeps = [];
    const transport = async (_path, options) => {
      const id = new URLSearchParams(options.body).get('id');
      if (id === 't1_b') {
        return {
          ok: false,
          status: 500,
          statusText: 'Server Error',
          url: 'https://www.reddit.com/api/sendreplies',
          text: 'oops',
          headers: {},
        };
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url: 'https://www.reddit.com/api/sendreplies',
        text: '{}',
        headers: {},
      };
    };

    const batch = await setReplyNotificationsBatch({
      fullnames: ['t1_a', 't1_b', 't1_a', 't1_c'], // t1_a deduplicated
      enabled: false,
      delayMs: 150,
      transport,
      sleepFn: async (ms) => sleeps.push(ms),
      onProgress: (p) => progressEvents.push(p),
    });

    assert.equal(batch.total, 3);
    assert.equal(batch.succeeded, 2);
    assert.equal(batch.failed, 1);
    assert.deepEqual(sleeps, [150, 150]);
    assert.equal(progressEvents.length, 3);
    assert.deepEqual(
      progressEvents.map((p) => [p.completed, p.total, p.succeeded, p.failed]),
      [
        [1, 3, 1, 0],
        [2, 3, 1, 1],
        [3, 3, 2, 1],
      ],
    );
  });
});
