# Companion Scan Quest: CI platform integration

Status as of 2026-11-02. This page sets out what the app uses on the CI platform, and
the changes that the platform owners still have to make. The user-facing side is in the
[Set up section of the README](../../README.md#set-up-sign-in-and-memory-servers).

## What the app uses

| Service | Used for | Configured in |
|---|---|---|
| CI Portal (`https://hub.ci.computer`) | Sign-in (OpenID Connect), the signed-in user's identity, and the list of the user's memory servers | `CI_PORTAL_URL` in `webxr-ar-ai/wrangler.toml` |
| Companion Memory servers (CI-Server) | A health check and the language-model list, for each server on the account | The Portal's app listing. The app holds no server addresses of its own. |
| Cloudflare Worker (`meta.ci.computer`) | Serves the app and the `/api/*` routes | `webxr-ar-ai/wrangler.toml` |

The app is a public OAuth client. Its client id is `ci-meta` (`CI_OAUTH_CLIENT_ID`), and it
has no secret.

## Sign-in flow

1. The user presses **Sign in with Companion Intelligence**. The browser reads the Portal
   URL and the client id from `GET /api/health` on the app's own origin. It creates a PKCE
   verifier and a state value, keeps them in `sessionStorage` for this tab, and opens the
   Portal's authorize endpoint with `response_type=code`, `client_id=ci-meta`,
   `redirect_uri=https://meta.ci.computer/`, `scope=openid profile email`, and
   `code_challenge_method=S256`.
2. The Portal sends the user back to `https://meta.ci.computer/?code=…&state=…`.
3. The app checks the state, then posts the code and the verifier to `POST /api/oauth/token`.
   The Worker exchanges them at the Portal's token endpoint and returns the access token,
   the ID token and the lifetime. The refresh token is never returned.
4. The app keeps the session in `localStorage` until the access token expires. It asks
   `GET /api/session` for the user's email and name; the Worker gets these from the
   Portal's userinfo endpoint.

## Memory discovery

Once a session exists, the app calls `POST /api/discover` with the tokens, without a tap:

1. The Worker calls `GET /api/users/me/apps?slug=ci-memory` on the Portal with the access
   token. The Portal answers this only for a registered public client.
2. For each listed server (at most three, and only with an `https` address, or a loopback
   address in development), the Worker calls `GET {server}/api/health` with a five-second
   timeout. If that passes, it calls `GET {server}/api/llm/models` with the ID token.
3. The overlay shows each server with its models. The user taps **Use** on one to choose it.
   The choice is kept in the browser, and signing out forgets it.

## Owner actions (open pull requests)

These changes are in other repositories. Until they are merged and deployed, sign-in and
discovery cannot complete. Scene capture still works.

### CI-Portal: companionintelligence/CI-Portal#1019

1. Register `ci-meta` as a public client in `PUBLIC_CLIENTS`:
   `{ clientId: 'ci-meta', name: 'Companion Scan Quest' }`.
2. Allow its redirect in `FIXED_PUBLIC_REDIRECTS`:
   `'ci-meta': ['https://meta.ci.computer/']`, the pattern `ci-er-connect` and
   `companion-atlas` use. The pull request also adds the name the consent screen shows.
3. Local development needs no entry: the Portal admits loopback redirects for any public
   client. The Worker accepts a loopback redirect only on the root path.

Then promote `dev` to `staging` and `main`.

### Companion Memory (CI-Server): companionintelligence/Companion-Memory#3527

4. Accept `ci-meta` in `auth.portal.audience` and list it in `auth.portal.captureClients`.
   The Portal stamps every id_token, and a memory server refuses a stamped token addressed to
   no appliance unless its client is a capture client. A memory server that sets
   `PORTAL_OIDC_AUDIENCE` or `PORTAL_OIDC_CAPTURE_CLIENTS` itself needs `ci-meta` in both.

A capture client's token gets the `capture` scope only, so `GET /api/llm/models` stays
closed to the app (403). After both changes are deployed, sign in on
`https://meta.ci.computer/` and press **Find my servers again**: each server's health
shows, but its model list reads as unavailable until Companion Memory opens that route to
app tokens.

## Local development

- `npm run dev` serves the app over https on port 8081.
- `npm run dev:worker` serves the Worker on port 8787. Vite forwards `/api/*` there;
  `WORKER_URL` changes the target.
- Sign-in in development works once step 1 has landed: the Portal admits the loopback redirect.

## Security notes

- The client has no secret. It uses PKCE with the S256 method.
- The state is checked on return. The verifier is removed from `sessionStorage` after one use.
- The Worker accepts a redirect only to this site's root, or to a loopback root for
  development. The token route therefore cannot be used for another application.
- Refresh tokens stay in the Worker. The browser keeps the access and ID tokens until they expire.
- The Worker calls only `https` memory servers (or loopback `http` in development), with no
  credentials, query or fragment in the address, and at most three per request.
- `public/_headers` sets a Content Security Policy that limits where scripts and connections can load from.

## Post-quantum tokens

Companion Hub's ADR 004, decision 6, lets a capture client ask the Portal for ML-DSA-65
(post-quantum) tokens instead of Ed25519. This app does so as follows:

1. On the return from the Portal, before the code exchange, the page itself reads the chosen
   memory server's `GET /api/health`, with no credentials, no redirects and a three-second
   timeout. Memory lets any page read that one route (`Access-Control-Allow-Origin: *`). If no
   server is chosen yet, as on a first sign-in, nothing is read.
2. If `portalTokenAlgs` lists `ML-DSA-65`, the page sends `tokenAlg: "ML-DSA-65"` to the
   Worker with the code, and the Worker sends `ci_token_alg=ML-DSA-65` to the Portal. The
   Worker accepts that exact value or none. It refuses any other value with 400 before the
   code is spent, and it fetches no address the page names. If the field is missing or odd,
   or the read fails or times out, the token is Ed25519, as before. An older Memory without
   the CORS header fails the read, so it stays on Ed25519. A failed read never stops the
   sign-in.
3. If the server then refuses the ML-DSA-65 ID token with 401, the browser remembers that
   server as Ed25519-only for 24 hours and ends the session. The app shows **Sign in again**,
   and that sign-in gets an Ed25519 token. A refused Ed25519 token is only reported, so this
   happens at most once a day for each server.

There is no refresh step: the Worker drops the refresh token, so the fallback is the next
sign-in. The Worker checks no token's signature itself. The Portal checks the access token,
and the memory server checks the ID token, so nothing in this repository has to verify
ML-DSA-65. Tests: `tests/unit/worker.test.js` and `tests/unit/PortalSession.test.js`,
"post-quantum tokens" and "which algorithm to ask for".
