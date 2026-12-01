export function extractPreviewUrls(body: string, limit = 2) {
  const prose = body.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const match of prose.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const raw = match[0].replace(/[),.!?;\]]+$/, '');
    try {
      const url = new URL(raw);
      if (!['http:', 'https:'].includes(url.protocol)) continue;
      url.hash = '';
      const normalized = url.toString();
      if (!seen.has(normalized)) {
        urls.push(normalized);
        seen.add(normalized);
      }
      if (urls.length >= limit) break;
    } catch { /* skip incomplete links */ }
  }
  return urls;
}
