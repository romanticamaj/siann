// The one link that leaves the app (m5c-ui-feedback-window; UI redesign 11.1,
// "The status bar and About"): the source link. Its address is the running
// engine's about.source.url (the ready line's `about`; the engine's
// SIANN_SOURCE_URL), the same one About and the status bar show. window.open
// is handed to the user's browser only for that address or a path under it,
// over https and with no credentials; every other address is denied, so a
// fault in the window's page cannot open another site.

function httpsAddress(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  return url;
}

// Whether `url` is the source address of `about` (engine.about's object) or under it.
export function sourceLinkAllowed(url: string, about: unknown): boolean {
  const source = httpsAddress((about as { source?: { url?: unknown } } | null | undefined)?.source?.url);
  const asked = httpsAddress(url);
  if (!source || !asked || asked.origin !== source.origin) return false;
  // URL has resolved "." and ".." (and their percent-encoded forms) by now.
  const base = source.pathname.replace(/\/+$/, '');
  return asked.pathname === base || asked.pathname.startsWith(`${base}/`);
}
