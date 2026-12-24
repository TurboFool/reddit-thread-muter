import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

describe('manifest & package integrity', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));

  it('defines a valid Manifest V3 configuration', () => {
    assert.equal(manifest.manifest_version, 3);
    assert.ok(manifest.name);
    assert.ok(manifest.version);
    assert.ok(manifest.permissions.includes('storage'));
    assert.ok(manifest.permissions.includes('activeTab'));
    assert.equal(manifest.background.type, 'module');
    assert.ok(existsSync(join(ROOT, manifest.background.service_worker)));
    assert.ok(existsSync(join(ROOT, manifest.action.default_popup)));
  });

  it('references existing content scripts and stylesheets', () => {
    assert.ok(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length > 0);
    for (const entry of manifest.content_scripts) {
      for (const jsFile of entry.js || []) {
        assert.ok(existsSync(join(ROOT, jsFile)), `Missing JS file: ${jsFile}`);
      }
      for (const cssFile of entry.css || []) {
        assert.ok(existsSync(join(ROOT, cssFile)), `Missing CSS file: ${cssFile}`);
      }
    }
  });

  it('contains valid PNG icons with matching dimensions', () => {
    for (const [sizeKey, iconPath] of Object.entries(manifest.icons)) {
      const fullPath = join(ROOT, iconPath);
      assert.ok(existsSync(fullPath), `Missing icon: ${iconPath}`);
      const buf = readFileSync(fullPath);
      assert.ok(buf.subarray(0, 8).equals(PNG_SIGNATURE), `Invalid PNG signature: ${iconPath}`);
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      const expected = Number(sizeKey);
      assert.equal(width, expected, `Unexpected width for ${iconPath}`);
      assert.equal(height, expected, `Unexpected height for ${iconPath}`);
    }
  });

  it('has no inline scripts or inline event handlers in popup.html (MV3 CSP)', () => {
    const html = readFileSync(join(ROOT, manifest.action.default_popup), 'utf8');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  });

  it('keeps version synchronized across manifest.json, package.json, and CHANGELOG.md', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    assert.equal(manifest.version, pkg.version, 'manifest.json and package.json versions must match');
    assert.ok(
      changelog.includes(`## [${manifest.version}]`),
      `CHANGELOG.md must contain a section for [${manifest.version}]`,
    );
  });

  it('passes node --check syntax validation on all JavaScript files', () => {
    const jsFiles = [
      'src/background.js',
      'src/content.js',
      'src/popup.js',
      'src/lib/url-parser.js',
      'src/lib/storage.js',
      'src/lib/reddit-api.js',
      'src/lib/selection-summary.js',
    ];
    for (const relPath of jsFiles) {
      execFileSync(process.execPath, ['--check', join(ROOT, relPath)]);
    }
  });
});
