/**
 * PortalSession — "Sign in with Companion Intelligence".
 *
 * This is the sign-on Companion Hub, CI-Server and the other first-party apps
 * use: OpenID Connect Authorization Code with PKCE (S256) against the CI Portal.
 * The app is a public client (no secret), registered with the Portal as
 * `ci-meta`. The code is exchanged on this site's Worker (/api/oauth/token),
 * because the Portal does not allow this origin to call its token endpoint.
 *
 * Tokens are kept per browser in localStorage, with their expiry. Refresh tokens
 * never reach the browser; a session simply ends when its access token does.
 *
 * Post-quantum tokens (Companion Hub ADR 004, decision 6): before the code exchange the
 * page reads the chosen memory server's /api/health, and asks the Worker for ML-DSA-65
 * tokens when that server says it checks them. If the server then refuses an ML-DSA-65
 * id token with 401 (an older Hub in front of it can do that), the app remembers the
 * server as Ed25519-only
 * for a day and ends the session, so the next sign-in gets an Ed25519 token. There is no
 * refresh token to swap the token without a sign-in.
 */

/** The scopes this app asks for. Matches the Portal's first-party clients. */
import { sameServer } from './localOnly.js';

export const PORTAL_SCOPE = 'openid profile email';

const LS_SESSION = 'companionScan.portalSession';
const SS_PKCE = 'companionScan.portalPkce';
const DEFAULT_LIFETIME_S = 3600;

/** Memory servers that refused an ML-DSA-65 token: { [base URL]: until (ms) }. */
const LS_ED25519_ONLY = 'companionScan.ed25519OnlyMemory';
/** How long a refusal holds before the app asks for ML-DSA-65 again. */
export const ED25519_ONLY_MS = 24 * 60 * 60 * 1000;
const ML_DSA_65 = 'ML-DSA-65';
/** How long sign-in waits for the memory server's health before choosing Ed25519. */
const HEALTH_TIMEOUT_MS = 3_000;

/**
 * The Portal and client this app signs in with, as the Worker is configured
 * (`CI_PORTAL_URL` and `CI_OAUTH_CLIENT_ID` in wrangler.toml). The browser reads them
 * from the Worker, so the authorize request and the code exchange cannot disagree.
 * @returns {Promise<{ portalUrl: string, clientId: string }>}
 * @throws {Error} when the Worker does not answer with its settings
 */
export async function portalConfig({ fetchFn = globalThis.fetch, api = '/api' } = {}) {
  const res = await fetchFn(`${api}/health`, { headers: { Accept: 'application/json' } }).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => null) : null;
  if (typeof data?.portalUrl !== 'string' || typeof data?.clientId !== 'string') {
    throw new Error('Sign-in is not available right now. Try again later.');
  }
  return { portalUrl: data.portalUrl, clientId: data.clientId };
}

/** Base64url without padding, as RFC 7636 and RFC 7515 require. */
export function base64url(bytes) {
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A random token of `byteLength` bytes, base64url-encoded. */
export function randomToken(byteLength = 32) {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

/** The S256 code challenge for a verifier (RFC 7636 §4.2). */
export async function pkceChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/** The callback the Portal returns the user to: this site's root, exactly. */
export function siteRedirect(location) {
  return `${location.origin}/`;
}

/**
 * The Portal's authorize URL for this app.
 * @returns {string}
 */
export function authorizeUrl({ portalUrl, clientId, redirectUri, state, challenge }) {
  const url = new URL(`${portalUrl}/api/auth/oauth2/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', PORTAL_SCOPE);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

/**
 * Start sign-in: read the Portal's settings from the Worker, remember the verifier
 * and state for this tab, then send the user to the Portal.
 * @returns {Promise<string>} the authorize URL the page navigates to
 * @throws {Error} when the Worker gives no settings; nothing is stored or sent
 */
export async function beginSignIn({
  win = globalThis.window,
  storage = globalThis.sessionStorage,
  fetchFn = globalThis.fetch,
  api = '/api',
} = {}) {
  const config = await portalConfig({ fetchFn, api });
  const verifier = randomToken(32);
  const state = randomToken(16);
  const redirectUri = siteRedirect(win.location);
  storage.setItem(SS_PKCE, JSON.stringify({ verifier, state, redirectUri }));
  const challenge = await pkceChallenge(verifier);
  const url = authorizeUrl({ ...config, redirectUri, state, challenge });
  win.location.assign(url);
  return url;
}

/**
 * Finish sign-in when the Portal has sent the user back with a code. Returns
 * the new session, or null when this load is not a sign-in return.
 *
 * `memoryUrl` is the memory server the app uses, if one is chosen. The page reads its
 * health and asks for ML-DSA-65 when the server lists it. A server remembered as
 * Ed25519-only is not read, so its token is Ed25519.
 * @throws {Error} when the return does not match this tab's sign-in, or the
 *   exchange fails. The one-time verifier is removed either way.
 */
export async function finishSignIn({
  win = globalThis.window,
  storage = globalThis.sessionStorage,
  local = globalThis.localStorage,
  fetchFn = globalThis.fetch,
  now = Date.now,
  api = '/api',
  memoryUrl = '',
} = {}) {
  const params = new URLSearchParams(win.location.search);
  const code = params.get('code');
  if (!code) return null;
  const state = params.get('state');

  const saved = readJson(storage, SS_PKCE);
  storage.removeItem(SS_PKCE);
  scrubQuery(win, ['code', 'state']);

  if (!saved || !state || state !== saved.state) {
    throw new Error('That sign-in did not start in this browser. Start it again.');
  }

  const exchange = { code, codeVerifier: saved.verifier, redirectUri: saved.redirectUri };
  if (memoryUrl && !isEd25519Only(memoryUrl, { local, now }) && await memoryAcceptsMlDsa(memoryUrl, { fetchFn })) {
    exchange.tokenAlg = ML_DSA_65;
  }
  const res = await fetchFn(`${api}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(exchange),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.accessToken) {
    throw new Error(data.message ?? 'Sign-in did not complete. Start again.');
  }

  const session = {
    accessToken: data.accessToken,
    idToken: data.idToken ?? null,
    expiresAt: now() + (data.expiresIn ?? DEFAULT_LIFETIME_S) * 1000,
    identity: null,
  };
  local.setItem(LS_SESSION, JSON.stringify(session));
  return session;
}

/** The stored session, or null when there is none or it has expired. */
export function getSession({ local = globalThis.localStorage, now = Date.now } = {}) {
  const session = readJson(local, LS_SESSION);
  if (!session?.accessToken || !(session.expiresAt > now())) return null;
  return session;
}

/** Forget the session in this browser. */
export function clearSession(local = globalThis.localStorage) {
  local.removeItem(LS_SESSION);
}

/**
 * Who the session belongs to (the Portal's userinfo, via this site's Worker).
 * Stores the identity with the session. A refused call ends the session.
 * @returns {Promise<{ sub: string|null, email: string|null, name: string|null }>}
 */
export async function fetchIdentity({
  session,
  fetchFn = globalThis.fetch,
  local = globalThis.localStorage,
  api = '/api',
} = {}) {
  const res = await fetchFn(`${api}/session`, {
    headers: { Authorization: `Bearer ${session.accessToken}`, Accept: 'application/json' },
  });
  if (!res.ok) {
    clearSession(local);
    throw new Error('Your sign-in has expired. Sign in again.');
  }
  const data = await res.json();
  const identity = { sub: data.sub ?? null, email: data.email ?? null, name: data.name ?? null };
  local.setItem(LS_SESSION, JSON.stringify({ ...session, identity }));
  return identity;
}

/**
 * The memory servers and language models the Portal lists for this account.
 * A refused listing ends the session (401); anything else is reported as-is.
 * @returns {Promise<{ portal: { ok: boolean, status: number }, memory: Array<object> }>}
 */
export async function discoverResources({
  session,
  fetchFn = globalThis.fetch,
  local = globalThis.localStorage,
  api = '/api',
} = {}) {
  const res = await fetchFn(`${api}/discover`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ accessToken: session.accessToken, idToken: session.idToken }),
  });
  if (!res.ok && res.status !== 401) {
    throw new Error('Could not look up your servers just now. Try again.');
  }
  const listing = await res.json().catch(() => ({}));
  // The Worker answers 200 with portal.status 401 when the Portal has refused the
  // sign-in, and that ends the session just as a 401 does.
  if (res.status === 401 || listing?.portal?.status === 401) clearSession(local);
  return listing;
}

/**
 * Check one of the user's memory servers: whether it answers. No credential goes to the
 * server; the Worker checks the address is on the account, and only then calls it. The app
 * calls this only after the user confirms they want to contact that server.
 * @returns {Promise<{ url: string, health: object }>}
 */
export async function checkMemoryServer({ session, url, fetchFn = globalThis.fetch, api = '/api' }) {
  const res = await fetchFn(`${api}/memory/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ accessToken: session.accessToken, url }),
  });
  if (!res.ok) throw new Error(`That server could not be checked (status ${res.status}).`);
  return res.json();
}

/**
 * The language models of the memory server the user has chosen. The sign-in token goes to
 * that server and to no other host: `url` must be the server the user chose.
 *
 * If the server refuses an ML-DSA-65 id token with 401, the server is remembered as
 * Ed25519-only for a day, the session ends and the answer says `signInAgain`. The next
 * sign-in then gets an Ed25519 token. An Ed25519 token refused is only reported, so this
 * cannot repeat.
 * @returns {Promise<{ url: string, llm: object, signInAgain?: true }>}
 */
export async function listMemoryModels({
  session,
  url,
  chosenUrl,
  fetchFn = globalThis.fetch,
  local = globalThis.localStorage,
  now = Date.now,
  api = '/api',
}) {
  if (!sameServer(url, chosenUrl)) {
    throw new Error('Only the memory server you chose can receive your sign-in.');
  }
  const res = await fetchFn(`${api}/memory/models`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ accessToken: session.accessToken, idToken: session.idToken, url }),
  });
  if (!res.ok) throw new Error(`The language models could not be listed (status ${res.status}).`);
  const answer = await res.json();
  if (answer?.llm?.status === 401 && tokenAlg(session.idToken) === ML_DSA_65) {
    rememberEd25519Only(url, { local, now });
    clearSession(local);
    return { ...answer, signInAgain: true };
  }
  return answer;
}

/**
 * The `alg` in a JWT's header, or null when the value is not a readable JWT. The
 * signature is not checked: the app only needs to know which kind of token it holds.
 * @param {string|null|undefined} jwt
 * @returns {string|null}
 */
export function tokenAlg(jwt) {
  const head = typeof jwt === 'string' ? jwt.split('.')[0] : '';
  if (!head) return null;
  try {
    const text = atob(head.replace(/-/g, '+').replace(/_/g, '/'));
    const alg = JSON.parse(text)?.alg;
    return typeof alg === 'string' ? alg : null;
  } catch {
    return null;
  }
}

/**
 * Whether a memory server says it checks ML-DSA-65 Portal tokens: its `GET /api/health`,
 * read from this page with no credentials, no redirects and a three-second timeout, lists
 * ML-DSA-65 in `portalTokenAlgs`. False for any failure, including a Memory too old to
 * allow the cross-origin read, so that server stays on Ed25519. Never throws.
 * @returns {Promise<boolean>}
 */
export async function memoryAcceptsMlDsa(memoryUrl, { fetchFn = globalThis.fetch } = {}) {
  try {
    const res = await fetchFn(`${memoryKey(memoryUrl)}/api/health`, {
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!res?.ok) return false;
    const algs = (await res.json())?.portalTokenAlgs;
    return Array.isArray(algs) && algs.includes(ML_DSA_65);
  } catch {
    return false;
  }
}

/** Whether a memory server refused an ML-DSA-65 token within the last day. */
export function isEd25519Only(memoryUrl, { local = globalThis.localStorage, now = Date.now } = {}) {
  const until = readJson(local, LS_ED25519_ONLY)?.[memoryKey(memoryUrl)];
  return typeof until === 'number' && until > now();
}

function rememberEd25519Only(memoryUrl, { local, now }) {
  const current = readJson(local, LS_ED25519_ONLY);
  const kept = {};
  // Expired entries are dropped, so the record never grows past the servers refused today.
  for (const [key, until] of Object.entries(current && typeof current === 'object' ? current : {})) {
    if (typeof until === 'number' && until > now()) kept[key] = until;
  }
  kept[memoryKey(memoryUrl)] = now() + ED25519_ONLY_MS;
  try {
    local?.setItem(LS_ED25519_ONLY, JSON.stringify(kept));
  } catch {
    // Storage full or unavailable: the next sign-in asks again, and is refused again.
  }
}

function memoryKey(memoryUrl) {
  return String(memoryUrl ?? '').trim().replace(/\/+$/, '');
}

function readJson(storage, key) {
  try {
    return JSON.parse(storage?.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

/** Remove query parameters from the address bar without a reload. */
function scrubQuery(win, names) {
  const params = new URLSearchParams(win.location.search);
  for (const name of names) params.delete(name);
  const rest = params.toString();
  win.history?.replaceState?.(null, '', win.location.pathname + (rest ? `?${rest}` : ''));
}
