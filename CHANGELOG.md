# Changelog

All notable changes to **Reddit Post Notification Muter** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Expanded GitHub installation, updating, quick-start, and Chromium browser instructions in `README.md`.
- Added GitHub Actions CI workflow (`.github/workflows/ci.yml`) to run `npm test` on pushes and pull requests to `main`.

## [1.0.4] - 2026-12-24

### Fixed
- **Top-right "Mute post" alignment on Shreddit `/notifications`** (`src/content.js`, `src/content.css`):
  - Targeted Reddit's exact `<notification-item>` / `<rpl-inbox-row>` structure confirmed via Chrome DevTools.
  - Placed the button as a normal-flow flex child (`order: 99; flex: 0 0 auto; align-self: flex-start; margin: 2px 0 0 12px;`) directly inside `<rpl-inbox-row>`, aligning it cleanly in the top-right corner of every notification without absolute positioning or overlapping avatars/text/thumbnails.

## [1.0.3] - 2026-12-24

### Fixed
- **Reverted "Mute post" button to clean in-flow placement underneath each notification** (`src/content.js`, `src/content.css`):
  - Removed absolute positioning and right-padding overrides that overlapped notification avatars/text on modern Reddit.
  - Preserved the `v1.0.2` single-card scoping so buttons always hide cleanly with their notification and never duplicate or orphan.

## [1.0.2] - 2026-12-24

### Fixed
- **Orphaned "Muted" pills & misplaced "Mute post" buttons** (`src/content.js`, `src/content.css`):
  - Attached the button directly inside the full-width notification card (`card`) that is tagged and hidden, preventing duplicate/orphaned "Muted" pills from remaining visible when a muted row is hidden.
  - Removed fragile `getBoundingClientRect()` right-offset calculation that matched full-row links and pushed buttons onto the left edge of notifications.
  - Applied pure CSS right-edge vertical centering (`top: 50%; right: 16px; transform: translateY(-50%)`).

## [1.0.1] - 2026-12-24

### Fixed
- **Notification "Mute post" button alignment** (`src/content.js`, `src/content.css`):
  - Positioned the inline button relative to the full-width single-item notification card (`findFullWidthNotificationHost`) instead of the shrunk inner text column.
  - Vertically centered the button (`top: 50%; transform: translateY(-50%); right: 16px;`) with consistent right-edge alignment across all notifications and right padding to prevent text overlap.

## [1.0.0] - 2026-12-24

### Added
- **Manifest V3 Chrome Extension** with zero runtime dependencies and no build step required.
- **Multi-Source Comment Discovery** (`src/lib/reddit-api.js`, `src/lib/url-parser.js`):
  - Recursively walks the post JSON comment tree (`/comments/<id>.json`).
  - Scans `/user/<name>/comments.json` history with smart early cutoff at the post's `created_utc`.
  - Merges comments visible in the page DOM (including Shreddit Shadow DOM and Old Reddit).
  - Supports `www`, `old`, `sh`, `new`, `redd.it`, `/gallery/`, mobile `/s/` share links, `t3_` fullnames, and bare post IDs.
- **Automated Batch Muting & Unmuting** (`src/background.js`):
  - Uses `/api/sendreplies` with the user's existing browser session (no API keys or passwords).
  - Proxies same-origin requests through an open Reddit tab when available.
  - Automatically refreshes modhash and falls back to `old.reddit.com` on `403`/`404`.
  - Retries `429` rate limits using `Retry-After` or exponential backoff.
- **Toolbar Popup** (`src/popup.html`, `src/popup.css`, `src/popup.js`):
  - Auto-detects the active Reddit post tab or accepts pasted post URLs/IDs.
  - Clear **`Mute Replies (N)`** / **`Re-mute Replies (N)`** / **`Unmute Replies (N)`** button labels with tooltips, contextual helper hint, status breakdown summary, and **`Select unmuted`** shortcut (`src/lib/selection-summary.js`).
  - Failed-item retry button and **Muted Posts** tab to manage saved posts (toggle inbox hiding, Re-scan & Mute only unmuted comments, Unmute All, Remove).
- **In-Page Post & Inbox Controls** (`src/content.js`, `src/content.css`):
  - Floating Shadow DOM pill & drawer on post pages (plus inline `mute my replies` link on Old Reddit).
  - One-click **Mute post** buttons on `/notifications` and `/message/*` items with optional auto-hiding.
  - Compact fixed bottom-right Shadow DOM pill (`#rpm-inbox-banner-host`) showing hidden muted notification count with **Show**/**Hide** and dismiss (`×`) controls—never injected into Reddit's CSS Grid/Flexbox shell.
  - Clean teardown of injected UI and hidden rows when **Enhance & filter Notifications/Inbox** is disabled.
- **Pure-Node PNG Icon Generator** (`scripts/generate-icons.mjs`) producing `icons/icon{16,32,48,128}.png`.
- **Unit & Manifest Test Suite** (`tests/*.test.js`) covering URL parsing, comment discovery, muting/fallback/retries, selection summaries, manifest/CSP integrity, and JS syntax validation.
- **Project Documentation & Versioning Controls**: `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `LICENSE`, and `.gitignore`.
