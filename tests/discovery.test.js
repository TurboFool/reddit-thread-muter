import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchAuthContext,
  discoverUserCommentsOnPost,
  mergeDiscoveredComments,
} from '../src/lib/reddit-api.js';

function makeJsonResponse(data, status = 200, url = 'https://www.reddit.com') {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    url,
    text: JSON.stringify(data),
    headers: { 'content-type': 'application/json' },
  };
}

describe('fetchAuthContext', () => {
  it('falls back to old.reddit.com to obtain modhash when www returns empty modhash', async () => {
    const calls = [];
    const primary = async (path) => {
      calls.push(['primary', path]);
      return makeJsonResponse({ data: { name: 'Alice', modhash: '' } });
    };
    const fallback = async (path) => {
      calls.push(['fallback', path]);
      return makeJsonResponse({ data: { name: 'Alice', modhash: 'old-modhash-999' } }, 200, 'https://old.reddit.com/api/me.json');
    };

    const auth = await fetchAuthContext(primary, fallback);
    assert.equal(auth.loggedIn, true);
    assert.equal(auth.username, 'Alice');
    assert.equal(auth.modhash, 'old-modhash-999');
    assert.equal(calls.length, 2);
  });

  it('reports loggedOut when user data is missing', async () => {
    const auth = await fetchAuthContext(async () => makeJsonResponse({}));
    assert.equal(auth.loggedIn, false);
    assert.equal(auth.username, null);
  });
});

describe('discoverUserCommentsOnPost', () => {
  it('combines deep tree comments, history comments, and DOM comments without duplicates', async () => {
    const postCreatedUtc = 1700001000;
    const postListing = [
      {
        data: {
          children: [
            {
              kind: 't3',
              data: {
                id: 'abc123',
                name: 't3_abc123',
                title: 'Huge Heated Thread',
                subreddit: 'AskReddit',
                author: 'SomeoneElse',
                created_utc: postCreatedUtc,
                permalink: '/r/AskReddit/comments/abc123/huge_heated_thread/',
                num_comments: 420,
                send_replies: true,
              },
            },
          ],
        },
      },
      {
        data: {
          children: [
            {
              kind: 't1',
              data: {
                id: 'c1',
                name: 't1_c1',
                author: 'other_user',
                body: 'top level by other',
                created_utc: 1700001100,
                replies: {
                  data: {
                    children: [
                      {
                        kind: 't1',
                        data: {
                          id: 'c2',
                          name: 't1_c2',
                          author: 'MyUser', // different casing
                          body: 'nested reply one',
                          created_utc: 1700001200,
                          score: 12,
                          send_replies: true,
                          permalink: '/r/AskReddit/comments/abc123/huge_heated_thread/c2/',
                          replies: {
                            data: {
                              children: [
                                { kind: 'more', data: { children: ['c99'] } },
                                {
                                  kind: 't1',
                                  data: {
                                    id: 'c3',
                                    name: 't1_c3',
                                    author: 'myuser',
                                    body: 'deeply nested reply two',
                                    created_utc: 1700001300,
                                    score: 5,
                                    send_replies: false,
                                    permalink: '/r/AskReddit/comments/abc123/huge_heated_thread/c3/',
                                    replies: '',
                                  },
                                },
                              ],
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    ];

    const historyCalls = [];
    const transport = async (path) => {
      if (path.startsWith('/comments/abc123.json')) {
        return makeJsonResponse(postListing);
      }
      if (path.startsWith('/user/myuser/comments.json')) {
        historyCalls.push(path);
        if (!path.includes('after=')) {
          return makeJsonResponse({
            data: {
              after: 't1_page1end',
              children: [
                {
                  kind: 't1',
                  data: {
                    id: 'c2',
                    name: 't1_c2',
                    link_id: 't3_abc123',
                    author: 'myuser',
                    body: 'nested reply one',
                    created_utc: 1700001200,
                    send_replies: true,
                  },
                },
                {
                  kind: 't1',
                  data: {
                    id: 'collapsed1',
                    name: 't1_collapsed1',
                    link_id: 't3_ABC123',
                    author: 'myuser',
                    body: 'hidden under load more comments',
                    created_utc: 1700001050,
                    send_replies: true,
                  },
                },
              ],
            },
          });
        }
        // Page 2 reaches older than postCreatedUtc - 60 -> triggers early stop!
        return makeJsonResponse({
          data: {
            after: 't1_should_not_fetch_page3',
            children: [
              {
                kind: 't1',
                data: {
                  id: 'oldpost',
                  name: 't1_oldpost',
                  link_id: 't3_other',
                  author: 'myuser',
                  body: 'comment on older post',
                  created_utc: postCreatedUtc - 120,
                },
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected path: ${path}`);
    };

    const domComments = [
      { id: 'c2', fullname: 't1_c2', author: 'myuser', body: 'short' },
      { id: 'domonly1', fullname: 't1_domonly1', author: 'MYUSER', body: 'seen only in DOM', createdUtc: 1700001400 },
      { id: 'someoneelse', fullname: 't1_someoneelse', author: 'bob', body: 'should be filtered out' },
    ];

    const result = await discoverUserCommentsOnPost({
      postId: 'abc123',
      username: 'myuser',
      domComments,
      maxPages: 10,
      pageDelayMs: 0,
      transport,
      sleepFn: async () => {},
    });

    assert.equal(result.post.postId, 'abc123');
    assert.equal(result.post.isPostAuthor, false);
    assert.equal(historyCalls.length, 2, 'Should stop early on page 2 after crossing post createdUtc');
    assert.equal(result.historyScan.pagesScanned, 2);
    assert.equal(result.historyScan.reachedPostCreation, true);
    assert.equal(result.historyScan.hitPageLimit, false);

    // Expect 4 unique comments sorted newest-first: domonly1, c3, c2, collapsed1
    assert.deepEqual(
      result.comments.map((c) => c.fullname),
      ['t1_domonly1', 't1_c3', 't1_c2', 't1_collapsed1'],
    );
    const c2 = result.comments.find((c) => c.fullname === 't1_c2');
    assert.deepEqual(c2.sources.sort(), ['dom', 'history', 'tree']);
    assert.equal(c2.body, 'nested reply one');
    assert.equal(c2.sendReplies, true);
  });

  it('detects when the user authored the post and sets hitPageLimit when pagination cap is reached', async () => {
    const postCreatedUtc = 1700000000;
    const postListing = [
      {
        data: {
          children: [
            {
              kind: 't3',
              data: {
                id: 'mypost',
                name: 't3_mypost',
                title: 'My Own Post',
                subreddit: 'test',
                author: 'OpUser',
                created_utc: postCreatedUtc,
                send_replies: true,
              },
            },
          ],
        },
      },
      { data: { children: [] } },
    ];

    const transport = async (path) => {
      if (path.startsWith('/comments/')) return makeJsonResponse(postListing);
      return makeJsonResponse({
        data: {
          after: 't1_nextpage',
          children: [
            {
              kind: 't1',
              data: {
                id: 'x1',
                name: 't1_x1',
                link_id: 't3_other',
                created_utc: postCreatedUtc + 500,
              },
            },
          ],
        },
      });
    };

    const result = await discoverUserCommentsOnPost({
      postId: 'mypost',
      username: 'opuser',
      maxPages: 2,
      pageDelayMs: 0,
      transport,
      sleepFn: async () => {},
    });

    assert.equal(result.post.isPostAuthor, true);
    assert.equal(result.historyScan.pagesScanned, 2);
    assert.equal(result.historyScan.reachedPostCreation, false);
    assert.equal(result.historyScan.hitPageLimit, true);
  });

  it('throws when username is missing (logged out)', async () => {
    await assert.rejects(
      () => discoverUserCommentsOnPost({ postId: 'abc123', username: '' }),
      /signed in/i,
    );
  });
});

describe('mergeDiscoveredComments', () => {
  it('prefers boolean sendReplies and longer body text during deduplication', () => {
    const merged = mergeDiscoveredComments(
      [{ id: 'a1', fullname: 't1_a1', body: 'hi', sendReplies: null, source: 'dom' }],
      [{ id: 'a1', fullname: 't1_a1', body: 'hi there full comment text', send_replies: false, source: 'history' }],
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0].sendReplies, false);
    assert.equal(merged[0].body, 'hi there full comment text');
  });
});
