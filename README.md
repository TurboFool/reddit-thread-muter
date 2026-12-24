# Reddit Post Notification Muter

A zero-dependency Chrome extension (Manifest V3) that finds **all of your comments on a specific Reddit post**—even when you did not author the post and even inside huge collapsed threads—and turns off reply notifications for all of them in one click.

It works on both **Modern Reddit** (`www.reddit.com` / `sh.reddit.com`) and **Old Reddit** (`old.reddit.com`), and can optionally hide already-received notifications from muted posts inside `/notifications` and `/message/*`.

---

## Features

- **Toolbar Popup**:
  - Auto-detects the active Reddit post tab, or accepts any pasted post URL, `redd.it` link, mobile `/s/` share link, `t3_` fullname, or raw post ID.
  - Displays clear **`Mute Replies (N)`** / **`Re-mute Replies (N)`** / **`Unmute Replies (N)`** actions with tooltips, a contextual status hint, and a **`Select unmuted`** shortcut when a thread has a mix of active and muted comments.
  - Demotes the mute button to a secondary style when all selected comments are already muted.
- **Multi-Source Comment Discovery**:
  1. Walks the post's JSON comment tree (including deeply nested replies).
  2. Scans your own `/user/<name>/comments.json` history (with smart early cutoff once it reaches comments older than the post) so replies hidden under *"load more comments"* are found too.
  3. Merges comments currently visible in the page DOM (including Shreddit Shadow DOM components and Old Reddit comment elements).
- **Floating Post Pill & Drawer**: A non-intrusive Shadow DOM button on Reddit post pages (plus an inline `mute my replies` link on Old Reddit) to scan and mute/unmute without leaving the thread.
- **Notifications & Inbox Enhancement**:
  - Adds a compact one-click **Mute post** button on notification items in `/notifications` and `/message/*`.
  - Optionally hides alerts from muted posts and shows a compact fixed bottom-right Shadow DOM pill (`Hid N muted notification(s)`) with **Show**/**Hide** and dismiss (`×`) controls.
  - Cleanly restores hidden rows and removes injected controls whenever the toggle is turned off.
- **Muted Posts Manager**: Tracks posts you have muted so you can toggle inbox hiding, **Re-scan & Mute** only new/unmuted replies, **Unmute All**, or remove entries anytime.

---

## Architecture

```text
reddit-thread-muter/
├── manifest.json                 # Chrome Manifest V3 definition
├── package.json                  # Project metadata & Node test/icon scripts
├── icons/                        # Generated PNG icons (16, 32, 48, 128)
├── scripts/
│   └── generate-icons.mjs        # Zero-dependency PNG icon generator
├── src/
│   ├── background.js             # MV3 service worker (API routing, storage, broadcasts)
│   ├── content.js                # Classic IIFE content script (Shadow DOM UI, inbox controls)
│   ├── content.css               # Minimal scoped styles for inline buttons & toast
│   ├── popup.html / .css / .js   # Toolbar popup UI
│   └── lib/
│       ├── url-parser.js         # Reddit post URL, share link, and route parsing
│       ├── reddit-api.js         # Multi-source discovery & /api/sendreplies batch client
│       ├── storage.js            # chrome.storage.local wrapper
│       └── selection-summary.js  # Pure UI wording & selection summary helper
└── tests/                        # Node.js built-in test runner suite
    ├── url-parser.test.js
    ├── discovery.test.js
    ├── muter.test.js
    ├── selection-summary.test.js
    └── manifest.test.js
```

---

## Load the Extension in Chrome

No build step is needed.

1. Open Chrome and navigate to `chrome://extensions`.
2. Toggle **Developer mode** on (top-right corner).
3. Click **Load unpacked**.
4. Select your local clone/folder of `reddit-thread-muter`.
5. Pin **Reddit Post Notification Muter** from the toolbar puzzle-piece menu for quick access.

---

## Permissions & Privacy

- **`storage`**: Saves your extension preferences and the list of muted posts locally in `chrome.storage.local`.
- **`activeTab`**: Detects the current Reddit post URL in the tab you are viewing when you open the popup.
- **Host permissions (`reddit.com` & `redd.it`)**: Uses your existing logged-in browser session to read your comments on a post, resolve `/s/` share links, and call Reddit's `/api/sendreplies` endpoint to turn reply notifications off or on.
- **No external servers, tracking, API keys, or passwords** are used.

---

## Development & Tests

Requires Node.js 18+.

Run the unit, manifest, CSP, and syntax validation tests:

```bash
npm test
```

Regenerate the PNG icons in `icons/`:

```bash
npm run icons
```

---

## Versioning & Releases

This project follows [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html) and [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

- See [CHANGELOG.md](CHANGELOG.md) for the release history.
- See [CONTRIBUTING.md](CONTRIBUTING.md) for commit conventions, version sync rules (`manifest.json` & `package.json`), and the step-by-step release checklist.

---

## Notes & Troubleshooting

- **"Sign in needed"**: Open `reddit.com` in Chrome, confirm you are signed into the account whose replies you want to mute, and re-open the popup.
- **Large comment history**: The history scan checks up to 10 pages (1,000 recent comments) and stops early once it passes the post's creation time. If you made more than 1,000 comments *after* posting in a thread, the popup displays a note showing the page cap was reached.
- **403 / Modhash handling**: On `www.reddit.com`, `/api/me.json` sometimes returns an empty `modhash`. The extension automatically checks `old.reddit.com/api/me.json` and falls back to `old.reddit.com/api/sendreplies` on `403`/`404`.
- **Rate limits (`429`)**: Batch updates run sequentially with a 350 ms delay and automatically honor `Retry-After` / exponential backoff up to 2 retries per item.
- **Existing tabs after install/reload**: Refresh already-open Reddit tabs once after loading or reloading the extension so the content script attaches cleanly.

---

## License

[MIT](LICENSE)
