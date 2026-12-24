import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRedditPostUrl,
  extractPostIdFromHref,
  isRedditPostUrl,
  isRedditNotificationsUrl,
} from '../src/lib/url-parser.js';

describe('parseRedditPostUrl', () => {
  it('parses standard www/old/sh/new subreddit post URLs', () => {
    const urls = [
      'https://www.reddit.com/r/AskReddit/comments/1abcde/some_post_title/',
      'https://old.reddit.com/r/AskReddit/comments/1abcde/some_post_title/',
      'https://sh.reddit.com/r/AskReddit/comments/1abcde',
      'https://new.reddit.com/r/AskReddit/comments/1ABCDE/title/?utm_source=share',
      'www.reddit.com/r/AskReddit/comments/1abcde/',
    ];

    for (const url of urls) {
      const parsed = parseRedditPostUrl(url);
      assert.ok(parsed, `Expected parsed result for ${url}`);
      assert.equal(parsed.postId, '1abcde');
      assert.equal(parsed.fullname, 't3_1abcde');
      assert.equal(parsed.subreddit, 'AskReddit');
      assert.equal(parsed.isShareLink, false);
      assert.equal(parsed.commentId, null);
    }
  });

  it('parses comment permalinks and captures commentId', () => {
    const parsed = parseRedditPostUrl(
      'https://www.reddit.com/r/programming/comments/1xyz99/title_here/k9m2p4q/?context=3',
    );
    assert.equal(parsed.postId, '1xyz99');
    assert.equal(parsed.fullname, 't3_1xyz99');
    assert.equal(parsed.commentId, 'k9m2p4q');
    assert.equal(parsed.subreddit, 'programming');
  });

  it('parses bare /comments/, /u/, /user/, /gallery/, and redd.it URLs', () => {
    assert.equal(parseRedditPostUrl('https://www.reddit.com/comments/abc123/').postId, 'abc123');
    assert.equal(parseRedditPostUrl('https://www.reddit.com/u/spez/comments/abc123/hello/').subreddit, 'u_spez');
    assert.equal(parseRedditPostUrl('https://www.reddit.com/user/spez/comments/abc123/hello/').postId, 'abc123');
    assert.equal(parseRedditPostUrl('https://www.reddit.com/gallery/gal789').postId, 'gal789');
    assert.equal(parseRedditPostUrl('https://redd.it/shrt42').postId, 'shrt42');
    assert.equal(parseRedditPostUrl('/r/webdev/comments/rel123/title/').postId, 'rel123');
  });

  it('identifies mobile /s/ share links', () => {
    const parsed = parseRedditPostUrl('https://www.reddit.com/r/pics/s/AbCdEf1234');
    assert.equal(parsed.isShareLink, true);
    assert.equal(parsed.postId, null);
    assert.equal(parsed.fullname, null);
    assert.equal(parsed.subreddit, 'pics');
    assert.equal(parsed.shareUrl, 'https://www.reddit.com/r/pics/s/AbCdEf1234');

    const userShare = parseRedditPostUrl('https://www.reddit.com/u/example/s/xyz789');
    assert.equal(userShare.isShareLink, true);
  });

  it('parses t3_ fullnames and bare post IDs', () => {
    const byFullname = parseRedditPostUrl('t3_1AbCdE');
    assert.equal(byFullname.postId, '1abcde');
    assert.equal(byFullname.fullname, 't3_1abcde');

    const byId = parseRedditPostUrl('  1z9x8c  ');
    assert.equal(byId.postId, '1z9x8c');
    assert.equal(byId.fullname, 't3_1z9x8c');
  });

  it('rejects non-Reddit domains and invalid inputs', () => {
    assert.equal(parseRedditPostUrl(''), null);
    assert.equal(parseRedditPostUrl(null), null);
    assert.equal(parseRedditPostUrl('https://example.com/r/foo/comments/123456/'), null);
    assert.equal(parseRedditPostUrl('https://evilreddit.com/r/foo/comments/123456/'), null);
    assert.equal(parseRedditPostUrl('https://www.reddit.com/r/AskReddit/'), null);
    assert.equal(parseRedditPostUrl('not a valid reddit url!'), null);
  });
});

describe('extractPostIdFromHref', () => {
  it('extracts IDs from relative and absolute hrefs', () => {
    assert.equal(extractPostIdFromHref('/r/news/comments/123ab/title/comment1/'), '123ab');
    assert.equal(extractPostIdFromHref('https://old.reddit.com/comments/99zz88/'), '99zz88');
    assert.equal(extractPostIdFromHref('t3_77aa66'), '77aa66');
    assert.equal(extractPostIdFromHref('hello'), null);
  });
});

describe('isRedditPostUrl & isRedditNotificationsUrl', () => {
  it('distinguishes post URLs from share links and bare IDs', () => {
    assert.equal(isRedditPostUrl('https://www.reddit.com/r/test/comments/abcde/'), true);
    assert.equal(isRedditPostUrl('https://redd.it/abcde'), true);
    assert.equal(isRedditPostUrl('https://www.reddit.com/r/test/s/xyz123'), false);
    assert.equal(isRedditPostUrl('abcde'), false);
  });

  it('matches Reddit notifications and message inbox routes', () => {
    assert.equal(isRedditNotificationsUrl('https://www.reddit.com/notifications'), true);
    assert.equal(isRedditNotificationsUrl('https://sh.reddit.com/notifications/'), true);
    assert.equal(isRedditNotificationsUrl('https://old.reddit.com/message/inbox/'), true);
    assert.equal(isRedditNotificationsUrl('https://old.reddit.com/message/unread'), true);
    assert.equal(isRedditNotificationsUrl('https://old.reddit.com/message/comments/'), true);
    assert.equal(isRedditNotificationsUrl('https://old.reddit.com/message/selfreply'), true);
    assert.equal(isRedditNotificationsUrl('https://old.reddit.com/message/mentions'), true);
    assert.equal(isRedditNotificationsUrl('https://old.reddit.com/message/messages'), true);
    assert.equal(isRedditNotificationsUrl('https://www.reddit.com/r/AskReddit/'), false);
    assert.equal(isRedditNotificationsUrl('https://example.com/notifications'), false);
  });
});
