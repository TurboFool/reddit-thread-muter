# Contributing & Versioning Controls

This document defines the versioning, commit, and release workflow for **Reddit Post Notification Muter**.

## Semantic Versioning

This project follows [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html) (`MAJOR.MINOR.PATCH`):

- **MAJOR (`X.0.0`)**: Breaking changes (e.g., incompatible `chrome.storage` schema changes, dropping support for a Reddit layout, or requiring major new browser permissions).
- **MINOR (`0.X.0`)**: Backwards-compatible new features (e.g., new filtering options, UI enhancements, or new URL format support).
- **PATCH (`0.0.X`)**: Backwards-compatible bug fixes, visual polish, and documentation updates that affect the packaged extension.

## Single Source of Truth

The extension version **must stay identical** in both:

- `manifest.json` (`"version"`)
- `package.json` (`"version"`)

And every released version must have a matching section in `CHANGELOG.md`.

## Commit Convention

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

- `feat:` — new user-facing feature (triggers a **MINOR** bump)
- `fix:` — bug fix or visual defect fix (triggers a **PATCH** bump)
- `docs:` — documentation-only changes
- `refactor:` — internal code change without behavior change
- `test:` — adding or updating tests
- `chore:` — tooling, config, or release commits (e.g., `chore(release): v1.0.1`)

## Release Checklist

1. **Decide the next version** based on changes in `CHANGELOG.md` under `## [Unreleased]`.
2. **Update version numbers** in both `manifest.json` and `package.json`.
3. **Update `CHANGELOG.md`**: rename `## [Unreleased]` items into a new `## [X.Y.Z] - YYYY-MM-DD` section and leave an empty `## [Unreleased]` section at the top.
4. **Run the full test suite**:
   ```bash
   npm test
   ```
   All tests must pass (including manifest validation, version sync, CSP checks, and `node --check` syntax checks).
5. **Commit the release**:
   ```bash
   git add manifest.json package.json CHANGELOG.md
   git commit -m "chore(release): vX.Y.Z"
   ```
6. **Create an annotated git tag**:
   ```bash
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   ```
7. **Push commit and tag to GitHub**:
   ```bash
   git push origin main --tags
   ```
8. **Create a GitHub Release** (optional but recommended):
   ```bash
   gh release create vX.Y.Z --title "vX.Y.Z" --notes-from-tag
   ```
9. **Reload in Chrome**: Open `chrome://extensions` and click **Reload** on the extension, then refresh any open Reddit tabs.
