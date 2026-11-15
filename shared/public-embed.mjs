// Catalog link validation is separate from permission to frame a provider.
// Parent verified PPV refuses safe sandboxed embedding (2026-11-05). No compatible
// public frame origin is currently established. Keep the sandbox for future adapters.
export const PUBLIC_FRAME_ORIGINS = [];
export const PUBLIC_FRAME_SANDBOX = 'allow-scripts allow-same-origin allow-presentation';
export const PPV_EMBED_BLOCK_REASON = 'PPV refuses safe sandboxed embedding ("Remove sandbox attributes on the iframe tag"). External only; in-app playback is blocked.';
export function publicCatalogUrl(value) {
  try {
    const u = new URL(value);
    return u.origin === 'https://taifood-blog.asia' && !u.username && !u.password && !u.search && !u.hash
      && /^\/embed\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(u.pathname) ? u.href : null;
  } catch { return null; }
}
export function publicEmbedUrl(value) {
  const url = publicCatalogUrl(value);
  return url && PUBLIC_FRAME_ORIGINS.includes(new URL(url).origin) ? url : null;
}
