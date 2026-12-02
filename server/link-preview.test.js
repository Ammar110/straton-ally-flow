import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicIp, normalizePreviewUrl, parseLinkMetadata } from './link-preview.js';

test('link previews reject local, private, credentialed, and unsafe URLs', () => {
  for (const url of [
    'http://localhost/admin', 'http://127.0.0.1/', 'http://10.1.2.3/',
    'http://169.254.169.254/latest/meta-data', 'http://[::1]/',
    'http://user:password@example.com/', 'file:///etc/passwd',
    'https://example.com:8080/',
  ]) assert.throws(() => normalizePreviewUrl(url), url);
  assert.equal(isPublicIp('8.8.8.8'), true);
  assert.equal(isPublicIp('192.168.1.1'), false);
  assert.equal(normalizePreviewUrl('https://example.com/path#section').toString(), 'https://example.com/path');
});

test('link previews read Open Graph metadata and safe relative images', () => {
  const preview = parseLinkMetadata(`
    <html><head>
      <title>Fallback title</title>
      <meta content="The launch &amp; notes" property="og:title">
      <meta name="description" content="A concise preview of the article.">
      <meta property="og:image" content="/cover.jpg">
      <meta property="og:site_name" content="Example News">
    </head></html>`, 'https://example.com/articles/launch');
  assert.equal(preview.title, 'The launch & notes');
  assert.equal(preview.description, 'A concise preview of the article.');
  assert.equal(preview.image, 'https://example.com/cover.jpg');
  assert.equal(preview.siteName, 'Example News');
});

test('link previews ignore images that point to private addresses', () => {
  const preview = parseLinkMetadata('<meta property="og:image" content="http://127.0.0.1/private.png">', 'https://example.com');
  assert.equal(preview.image, null);
});

test('link preview parser accepts a URL object after a successful fetch', () => {
  const preview = parseLinkMetadata('<title>Example Domain</title>', new URL('https://example.com'));
  assert.equal(preview.title, 'Example Domain');
});
