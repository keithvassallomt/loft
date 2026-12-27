/**
 * Where a link should open: inside the service view (calls, SSO/auth popups, the
 * app's own navigation) or handed to the user's default browser (everything else).
 *
 * Pure decisions only — no electron import — so the whole policy is unit-testable;
 * serviceView.ts wires these to setWindowOpenHandler / will-navigate and does the
 * actual shell.openExternal.
 */
export type LinkAction = 'in-app' | 'external';
/** A new tab can also be loaded in the service's own view, in place of the page asking for it. */
export type WindowOpenAction = LinkAction | 'same-view';

function originOf(url: string): string | undefined {
  try {
    // Opaque origins (javascript:/data:/blob:) serialize to "null" and must not be
    // classified as cross-origin — they're page-generated, never something to fling
    // to the browser. Treat as unclassifiable (undefined) so callers don't hijack.
    const o = new URL(url).origin;
    return o === 'null' ? undefined : o;
  } catch { return undefined; }
}

/**
 * Same top-level origin? An unparseable TARGET returns true (we never hijack a URL
 * we can't classify — leave it to the page); an unparseable current URL with a real
 * target is not same-origin.
 */
export function isSameOrigin(currentUrl: string, targetUrl: string): boolean {
  const target = originOf(targetUrl);
  if (target === undefined) return true;
  return originOf(currentUrl) === target;
}

/** Schemes we're willing to hand to the OS: pages, plus the obvious mailto/tel. */
export function isExternallyOpenable(url: string): boolean {
  try {
    const scheme = new URL(url).protocol;
    return scheme === 'https:' || scheme === 'http:' || scheme === 'mailto:' || scheme === 'tel:';
  } catch { return false; }
}

/**
 * Messenger shares facebook.com with all of Facebook, so same-origin isn't enough
 * to mean "the app". Keep the messaging surface and the auth flows in-window; a nav
 * to a post / profile / photo / group / etc. is the user leaving Messenger and
 * belongs in the browser. Lenient toward in-app (an unparseable URL, and anything
 * under an auth prefix, stays) so a login can never be flung out to the browser.
 */
export function messengerKeepsInApp(targetUrl: string): boolean {
  let u: URL;
  try { u = new URL(targetUrl); } catch { return true; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return true; // non-web — don't hijack
  const path = u.pathname;
  if (path === '/') return true; // logged-out redirect target — never hijack
  // '/two_step_verification' is where the re-login flow's "Continue" button goes to approve
  // the login on another device — /two_step_verification/two_factor. '/two_factor' below does
  // NOT cover it: these are prefix matches on the FIRST path segment, so a nested path under
  // a different parent never matches. Sending it out stranded the whole flow in the default
  // browser, which cannot complete it — the session being in Loft.
  const KEEP = [
    '/messages', '/e2ee', '/login', '/checkpoint', '/recover',
    '/two_factor', '/two_step_verification',
  ];
  return KEEP.some((p) => path === p || path.startsWith(p + '/') || path.startsWith(p + '.'));
}

/** One of Slack's own addresses, a workspace's (`acme.slack.com`) included. */
function isSlackHost(host: string): boolean {
  return ['slack.com', 'slack-gov.com'].some((d) => host === d || host.endsWith(`.${d}`));
}

/** Slack itself, as opposed to the pages for signing in to it: `app.slack.com/client/...`. */
function isSlackClient(url: string): boolean {
  try {
    const u = new URL(url);
    return isSlackHost(u.hostname) && u.hostname.startsWith('app.') && /^\/client(\/|$)/.test(u.pathname);
  } catch { return false; }
}

/**
 * Signing in to Slack crosses origins: app.slack.com -> slack.com (email and confirmation code)
 * or the workspace's own address -> possibly a company's sign-in page, which can be anywhere ->
 * back to app.slack.com. So while Slack itself is not on screen, every navigation stays, for the
 * reason Element's do. Once it is, only Slack's own addresses do (that is where an expired
 * session or a sign-out goes), except the file host: those are the user's downloads.
 */
function slackKeepsInApp(currentUrl: string, targetUrl: string): boolean {
  if (!isSlackClient(currentUrl) || isSameOrigin(currentUrl, targetUrl)) return true;
  const { hostname } = new URL(targetUrl); // parses, or isSameOrigin would have kept it
  return isSlackHost(hostname) && !hostname.startsWith('files.');
}

/**
 * The last step of signing in to Slack by email is a list of workspaces whose "Open" links ask
 * for a new tab. That tab IS the service, so it belongs in the view that asked: the browser is
 * not signed in, and a second window would leave this view on the list. Help and legal pages on
 * the same hosts are ordinary links.
 */
function isSlackSignInTab(currentUrl: string, targetUrl: string): boolean {
  try {
    const from = new URL(currentUrl);
    const to = new URL(targetUrl);
    if (!isSlackHost(from.hostname) || isSlackClient(currentUrl)) return false;
    if (to.protocol !== 'https:' || !isSlackHost(to.hostname)) return false;
    return !/^\/(intl|help|legal|trust|terms|privacy)(-|\/|$)/.test(to.pathname);
  } catch { return false; }
}

/**
 * A top-level navigation of the service view (will-navigate). Cross-origin leaves;
 * same-origin stays — except Messenger, which additionally must leave when it exits
 * the messaging app (that's Bug 1: a Facebook link replacing the Messenger view), and
 * except Element and Slack, whose logins are inherently cross-origin (see below).
 */
export function classifyNavigation(serviceId: string, currentUrl: string, targetUrl: string): LinkAction {
  // Element logs in by redirecting the TOP-LEVEL view through a cross-origin chain:
  // app.element.io -> the homeserver's SSO endpoint -> often an identity provider -> back
  // with a login token. Homeservers and IdPs are arbitrary, so unlike Messenger's auth
  // paths there is nothing to allow-list. Sending any leg to the browser strands the whole
  // flow there — the user logs in outside Loft and the callback can never come back.
  //
  // Costless, because a top-level navigation is not how Element opens a link the user
  // clicked: those are target=_blank / window.open, which classifyWindowOpen still sends
  // to the browser. A cross-origin *navigation* here is essentially always auth.
  if (serviceId === 'element') return 'in-app';
  if (serviceId === 'slack') return slackKeepsInApp(currentUrl, targetUrl) ? 'in-app' : 'external';
  if (!isSameOrigin(currentUrl, targetUrl)) return 'external';
  if (serviceId === 'messenger') return messengerKeepsInApp(targetUrl) ? 'in-app' : 'external';
  return 'in-app';
}

/**
 * A window.open / target=_blank request (setWindowOpenHandler). Send it to the
 * browser only when it's a user-clicked link (a foreground/background tab) AND
 * cross-origin. Everything else stays in-app:
 *   - same-origin popups  -> Messenger opens calls same-origin, so this is what
 *     guarantees a call popup is NEVER flung to the browser, whatever its disposition;
 *   - cross-origin 'new-window'/'other' -> popups opened WITH window features (calls,
 *     most SSO/OAuth), which must stay in Electron to complete.
 *
 * Known gap: a FEATURELESS cross-origin window.open (disposition 'foreground-tab') is
 * indistinguishable from a user clicking a cross-origin link, so it goes to the
 * browser. That's correct for the common case (external links — the whole point) and
 * only wrong for the rare OAuth flow that opens its popup without dimensions.
 *
 * Slack's sign-in is the exception, and the one tab that replaces the page asking for it.
 */
export function classifyWindowOpen(
  serviceId: string, currentUrl: string, targetUrl: string, disposition: string,
): WindowOpenAction {
  const tabLike = disposition === 'foreground-tab' || disposition === 'background-tab';
  if (tabLike && serviceId === 'slack' && isSlackSignInTab(currentUrl, targetUrl)) return 'same-view';
  if (tabLike && !isSameOrigin(currentUrl, targetUrl)) return 'external';
  return 'in-app';
}
