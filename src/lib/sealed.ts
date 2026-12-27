/**
 * Some places show a page and let it fetch nothing from elsewhere, as claude.ai
 * does with its artifacts. No song can be looked up there, and asking again or
 * checking the connection would not help. The browser says so when it stops a
 * request, a moment before the request fails.
 */
let sealed = false;

globalThis.document?.addEventListener('securitypolicyviolation', (e) => {
  if (e.disposition === 'enforce' && /^https:\/\/([\w-]+\.)*apple\.com(\/|$)/.test(e.blockedURI)) sealed = true;
});

export const isSealed = (): boolean => sealed;
