/**
 * Companion Scan Quest — the Worker in front of the static app.
 *
 * It serves the app from the ASSETS binding and answers the few /api routes the
 * browser cannot call itself. The CI Portal's token endpoint and its app listing
 * do not allow this site's origin, so the Worker makes those calls server-side,
 * the same way the Companion Scan web app exchanges its code. Every client here
 * is a public PKCE client: there is no client secret anywhere.
 *
 *   GET  /api/health        → { ok, portalUrl, clientId }
 *   POST /api/oauth/token   { code, codeVerifier, redirectUri, memoryUrl? } → { accessToken, idToken, expiresIn, scope }
 *   GET  /api/session       Bearer <idToken> → { sub, email, name }
 *   POST /api/discover      { accessToken, idToken } → memory servers and their language models
 *   GET  /.well-known/assetlinks.json → the Quest app's Digital Asset Links, from the
 *                           Worker's QUEST_APP_* settings (404 until a fingerprint is set)
 *
 * Refresh tokens never leave the Worker, and nothing here refreshes: a session ends with
 * its access token. The Worker checks no token's signature itself. The Portal checks the
 * access token, and the memory server checks the id token.
 *
 * Post-quantum tokens (Companion Hub ADR 004, decision 6): when the app names the memory
 * server it uses, the code exchange first reads that server's /api/health, with no
 * credentials, and asks the Portal for ML-DSA-65 tokens if the server lists ML-DSA-65 in
 * `portalTokenAlgs`. Any other answer, or none in time, keeps Ed25519, as before.
 *
 * That health read is the one call made before the Portal has listed the server, because
 * no token exists yet. It sends nothing but the request itself. Every other call goes only
 * to the memory servers the Portal itself lists for the signed-in user, over https (or
 * loopback for local development), with a short timeout.
 *
 * The rules this file applies live in ./rules.js. Only the default export is a
 * named entry here: the Workers runtime rejects any other export from this module.
 */

import { ML_DSA_65, assetLinks, isAllowedRedirect, memoryBase, settings } from './rules.js';

const ASSET_LINKS_PATH = '/.well-known/assetlinks.json';

/** The Portal app slug a user's memory server is installed under. */
const MEMORY_APP_SLUG = 'ci-memory';

const PROBE_TIMEOUT_MS = 5_000;
/** How long the code exchange waits for a memory server's health before choosing Ed25519. */
const TOKEN_ALG_TIMEOUT_MS = 3_000;
const MAX_MEMORY_SERVERS = 3;
const MAX_MODELS = 50;
// An ML-DSA-65 token is about 5 KB, and /api/memory/models carries two of them.
const MAX_BODY_BYTES = 32 * 1024;

export default {
  /** @param {Request} request @param {{ ASSETS: { fetch: (r: Request) => Promise<Response> }, CI_PORTAL_URL?: string, CI_OAUTH_CLIENT_ID?: string, QUEST_APP_PACKAGE?: string, QUEST_APP_CERT_SHA256?: string }} env */
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === ASSET_LINKS_PATH) return assetLinksResponse(request, env);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await route(request, url, settings(env));
    } catch {
      return json({ error: 'server_error', message: 'Something went wrong on the server. Try again.' }, 500);
    }
  },
};

async function route(request, url, cfg) {
  const { pathname } = url;
  const method = request.method;
  if (pathname === '/api/health' && method === 'GET') {
    return json({ ok: true, portalUrl: cfg.portalUrl, clientId: cfg.clientId });
  }
  if (pathname === '/api/oauth/token' && method === 'POST') {
    return tokenExchange(request, url, cfg);
  }
  if (pathname === '/api/session' && method === 'GET') {
    return session(request, cfg);
  }
  if (pathname === '/api/discover' && method === 'POST') {
    return discover(request, cfg);
  }
  if (pathname === '/api/memory/check' && method === 'POST') {
    return memoryCheck(request, cfg);
  }
  if (pathname === '/api/memory/models' && method === 'POST') {
    return memoryModels(request, cfg);
  }
  return json({ error: 'not_found', message: 'No such endpoint.' }, 404);
}

/**
 * The Quest app's Digital Asset Links, as application/json. Until a certificate
 * fingerprint is configured the path is like any missing file: the site's 404 page.
 */
function assetLinksResponse(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const statements = assetLinks(env);
  if (!statements) return env.ASSETS.fetch(request);
  const body = JSON.stringify(statements, null, 2);
  return new Response(request.method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function tokenExchange(request, url, cfg) {
  const body = await readJson(request);
  const { code, codeVerifier, redirectUri, memoryUrl } = body ?? {};
  if (typeof code !== 'string' || !code) return badRequest('The sign-in code is missing.');
  if (typeof codeVerifier !== 'string' || codeVerifier.length < 43 || codeVerifier.length > 128) {
    return badRequest('The sign-in verifier is missing or malformed.');
  }
  if (typeof redirectUri !== 'string' || !isAllowedRedirect(redirectUri, url.origin)) {
    return badRequest('The redirect address is not this site.');
  }

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: cfg.clientId,
    code_verifier: codeVerifier,
  });
  if (await acceptsMlDsa(memoryUrl)) form.set('ci_token_alg', ML_DSA_65);

  const res = await fetch(`${cfg.portalUrl}/api/auth/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || typeof data?.access_token !== 'string') {
    return json({
      error: 'token_exchange_failed',
      status: res.status,
      message: 'Companion Intelligence did not complete the sign-in. Start again.',
    }, res.status === 400 ? 400 : 401);
  }
  return json({
    accessToken: data.access_token,
    idToken: typeof data.id_token === 'string' ? data.id_token : null,
    expiresIn: typeof data.expires_in === 'number' ? data.expires_in : null,
    scope: typeof data.scope === 'string' ? data.scope : null,
  });
}

/**
 * Whether the memory server the app uses says it checks ML-DSA-65 Portal tokens. Reads its
 * /api/health with no credentials, no redirects and a short timeout. False for no address,
 * an address that is not https, a server that does not answer in time, or an answer without
 * ML-DSA-65 in `portalTokenAlgs`. The answer only chooses the token's algorithm: none of it
 * is returned, and no token goes to the server here.
 */
async function acceptsMlDsa(memoryUrl) {
  const base = memoryBase(typeof memoryUrl === 'string' ? memoryUrl : '');
  if (!base) return false;
  const health = await probe(`${base}/api/health`, {}, { redirect: 'error', timeoutMs: TOKEN_ALG_TIMEOUT_MS });
  const algs = health.ok ? health.body?.portalTokenAlgs : null;
  return Array.isArray(algs) && algs.includes(ML_DSA_65);
}

async function session(request, cfg) {
  const token = bearer(request);
  if (!token) return json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  const res = await fetch(`${cfg.portalUrl}/api/auth/oauth2/userinfo`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (!res.ok) return json({ error: 'unauthorized', message: 'Your sign-in has expired. Sign in again.' }, 401);
  const info = await res.json().catch(() => ({}));
  return json({
    sub: typeof info.sub === 'string' ? info.sub : null,
    email: typeof info.email === 'string' ? info.email : null,
    name: typeof info.name === 'string' ? info.name : null,
  });
}

async function discover(request, cfg) {
  const body = await readJson(request);
  const accessToken = typeof body?.accessToken === 'string' ? body.accessToken : null;
  if (!accessToken) return json({ error: 'unauthorized', message: 'Sign in first.' }, 401);

  // Which memory servers does this user have? The Portal answers this only for a
  // registered public client, so a refusal here means the app is not registered yet.
  const listing = await fetch(`${cfg.portalUrl}/api/users/me/apps?slug=${MEMORY_APP_SLUG}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  if (!listing.ok) {
    return json({
      portal: { ok: false, status: listing.status },
      memory: [],
    });
  }
  const data = await listing.json().catch(() => ({}));
  const apps = (Array.isArray(data.apps) ? data.apps : [])
    .filter((app) => app && typeof app.url === 'string')
    .slice(0, MAX_MEMORY_SERVERS);

  // Listing is not contacting. Nothing here reaches a memory server or sends a token to one:
  // each server is checked only when the user asks (POST /api/memory/check), and the sign-in
  // token goes only to the server the user then chooses (POST /api/memory/models).
  const memory = apps.map(describeMemory);
  return json({ portal: { ok: true, status: listing.status }, memory });
}

function describeMemory(app) {
  const name = typeof app.deviceName === 'string' && app.deviceName ? app.deviceName : 'Memory server';
  const base = memoryBase(app.url);
  if (!base) {
    return { name, url: null, checked: true, health: { ok: false, status: 0, reason: 'insecure_address' }, llm: null };
  }
  return { name, url: base, checked: false, health: null, llm: null };
}

/**
 * The memory servers the Portal lists for this account, normalised. Null when the Portal
 * refuses the listing. A request to a server is made only if it is in this set.
 */
async function listedMemoryBases(cfg, accessToken) {
  const listing = await fetch(`${cfg.portalUrl}/api/users/me/apps?slug=${MEMORY_APP_SLUG}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  if (!listing.ok) return null;
  const data = await listing.json().catch(() => ({}));
  const apps = (Array.isArray(data.apps) ? data.apps : []).slice(0, MAX_MEMORY_SERVERS);
  return new Set(apps.map((app) => memoryBase(app?.url)).filter(Boolean));
}

/**
 * Check one of the user's memory servers: its health, with no credentials sent. The
 * app asks for this only after the user confirms they want to contact that server.
 */
async function memoryCheck(request, cfg) {
  const body = await readJson(request);
  const accessToken = typeof body?.accessToken === 'string' ? body.accessToken : null;
  if (!accessToken) return json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  const target = await listedTarget(body, cfg, accessToken);
  if (target.response) return target.response;

  const health = await probe(`${target.base}/api/health`, {}, { redirect: 'error' });
  return json({
    url: target.base,
    health: {
      ok: health.ok,
      status: health.status,
      portalAuthEnabled: health.body?.portalAuthEnabled ?? null,
      apiVersion: health.body?.apiVersion ?? null,
    },
  });
}

/**
 * The language models of one of the user's memory servers. The sign-in token is sent to
 * that server, and to no other host: the address must be one the Portal lists for the user.
 */
async function memoryModels(request, cfg) {
  const body = await readJson(request);
  const accessToken = typeof body?.accessToken === 'string' ? body.accessToken : null;
  const idToken = typeof body?.idToken === 'string' ? body.idToken : null;
  if (!accessToken || !idToken) return json({ error: 'unauthorized', message: 'Sign in first.' }, 401);
  const target = await listedTarget(body, cfg, accessToken);
  if (target.response) return target.response;

  const llm = await listModels(`${target.base}/api/llm/models`, idToken);
  return json({ url: target.base, llm });
}

/** Validates the address in a request against the user's listing. { base } or { response }. */
async function listedTarget(body, cfg, accessToken) {
  const base = memoryBase(typeof body?.url === 'string' ? body.url : '');
  if (!base) return { response: badRequest('The memory server address must be https.') };
  const listed = await listedMemoryBases(cfg, accessToken);
  if (!listed) {
    return { response: json({ error: 'unauthorized', message: 'Your sign-in has expired. Sign in again.' }, 401) };
  }
  if (!listed.has(base)) {
    return { response: json({ error: 'not_listed', message: 'That server is not on your account.' }, 404) };
  }
  return { base };
}

async function listModels(url, idToken) {
  const res = await probe(url, { Authorization: `Bearer ${idToken}` }, { redirect: 'error' });
  if (!res.ok) return { ok: false, status: res.status, models: [] };
  const list = Array.isArray(res.body) ? res.body : Array.isArray(res.body?.models) ? res.body.models : [];
  const models = list.slice(0, MAX_MODELS)
    .map((m) => ({
      id: String(m?.name ?? m?.model ?? m?.id ?? ''),
      vision: m?.vision === true,
      tools: m?.tools === true,
      thinking: m?.thinking === true,
    }))
    .filter((m) => m.id);
  return { ok: true, status: res.status, models };
}

/**
 * A GET with a timeout that never throws: { ok, status, body }. `redirect: 'error'` stops a
 * server from bouncing the request, and any token with it, to another host.
 */
async function probe(url, headers = {}, { redirect = 'follow', timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', ...headers },
      redirect,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

function bearer(request) {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '');
  return match ? match[1] : null;
}

async function readJson(request) {
  const text = await request.text();
  if (!text || text.length > MAX_BODY_BYTES) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function badRequest(message) {
  return json({ error: 'bad_request', message }, 400);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
