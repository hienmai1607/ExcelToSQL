# Security hardening (December 2026, group 1)

This change adds four protections that cost microseconds per request. One of them, the access cache, makes requests faster. Malware scanning of attachments and VBA macro signing are planned as the next group.

| Protection | What it stops | Cost |
|---|---|---|
| Access cache | Repeating 2–3 identity queries on every API call | 0.49 ms → 0.003 ms per request on the desktop (more saved when SQL Server is on another machine) |
| Cross-site write guard | A malicious web page using a signed-in user's Windows identity to change data | One header comparison |
| Security headers | Injected scripts, framing (clickjacking), content sniffing, cached API data | A few header writes |
| Local-only auth modes | Anyone on the network acting as the service account or as any user they name | One address check |

## Behaviour

### Access cache (`core/auth.py`)
- A user's resolved access (user ID, scopes and page permissions) is kept in memory for `AUTH_CACHE_SECONDS` (default `30`; `0` turns it off).
- Users that are unknown or inactive are never cached; each attempt checks the database and is logged.
- **Administrator saves clear the cache immediately in the worker that handled the save.** This covers saves of users, roles, the User Master batch and User Access batch. With several API workers (`--workers 4`), the other workers pick up the change within the cache window. So a deactivated user or a removed role takes effect within 30 seconds at most.
- Changes made directly in SQL also take effect within the cache window.
- SQL procedures still recheck roles, stages and ownership on every write, so the cache never widens what SQL allows.

### Cross-site write guard (`core/security.py`, `core/main.py`)
With Windows authentication, the browser attaches the user's identity to every request to the site, including requests that another web page triggers. The guard refuses `POST`/`PUT`/`PATCH`/`DELETE` to `/api/` when the browser marks the request as coming from another site. It runs before authentication.
- **Modern browsers** (Edge, Chrome, Firefox, Safari) send `Sec-Fetch-Site`. Only `same-origin` (the workbench) and `none` (typed by the user) are accepted.
- **Browsers that only send `Origin`:** the origin must match the request's `Host`, `X-Forwarded-Host` or `X-Original-Host`.
- **Excel workbooks (WinHTTP/MSXML) and scripts** send neither header and are unaffected.
- **Trusted other sites** can be listed in `ALLOWED_ORIGINS`, comma-separated (e.g. `https://portal.company.local`). None are needed today.
- A blocked request gets `403 "This request came from another site and was blocked."` and a `cross_site_blocked` warning in the log.

### Security headers (every response)
- **All responses:**
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: same-origin`
  - `X-Frame-Options: DENY`
  - `Permissions-Policy`, which turns off camera, microphone, location, payment and USB
- **Workbench pages:** a `Content-Security-Policy` that allows only the workbench's own scripts. There are no inline scripts and no `eval`. Styles may be inline (React style attributes); images, fonts and frames may come from the site, `data:` and `blob:` (downloads and previews). Other sites cannot frame the page.
- **API JSON:** `Cache-Control: no-store, private` and `Content-Security-Policy: default-src 'none'`.
  - Downloads keep their own headers and get no policy, so PDFs and Excel files open as before.
- **HSTS:**
  - `Strict-Transport-Security: max-age=31536000` is sent when the proxy reports HTTPS (`X-Forwarded-Proto: https`) or `SECURITY_HSTS=1` is set.
  - IIS may not send `X-Forwarded-Proto`. On the VM, either set `SECURITY_HSTS=1` or add the header in IIS.
- `/docs` (Swagger) is left without the workbench policy because it loads its own resources.

### Compression and browser caching (December 2026, `core/main.py`, `core/security.py`)
- **Compression:** responses over 1 KB are compressed with gzip for clients that ask for it (browsers).
  - Measured on the desktop: one page of the Opportunity list went from 980 KB to 109 KB (1.3 s to 0.36 s).
  - The workbench script went from 706 KB to 215 KB, and the stylesheet from 243 KB to 41 KB.
  - Excel/WinHTTP clients that do not send `Accept-Encoding: gzip` receive plain responses as before.
- **Caching:**
  - Built files under `/workbench/assets/` (scripts, styles, images, fonts) are sent with `Cache-Control: public, max-age=31536000, immutable`. Their names contain a content hash, so each build gets new names.
  - Workbench pages are sent with `Cache-Control: no-cache`, so a new release is picked up on the next load without a hard refresh.
  - A missing asset (404 JSON) is never cached this way.
- **IIS on the VM:** dynamic compression in IIS is not needed for these responses. If it is already on, IIS passes the API's gzip through.

### Local-only authentication modes (`core/auth.py`)
- `local_windows` and `development_header` now accept callers on the same machine only (`127.0.0.1`/`::1`). Other callers get `403 "This API accepts local connections only…"`.
  - Before this change, starting the API with `--host 0.0.0.0` in those modes let anyone on the network act as the account running the API, or as any user they named.
- `local_windows` also refuses requests that carry `X-Authenticated-User` or `X-Proxy-Secret`. Those headers mean an authenticating proxy sits in front, where this mode would make every user the service account; the fix is `AUTH_MODE=trusted_proxy`.
- `trusted_proxy` is unchanged.
- **Test period:** with `development_header`, the PCs listed in `AUTH_TEST_CLIENTS` may sign in too. See [Testing from other PCs](authentication-and-deployment.md#testing-from-other-pcs).

### Security log
Refusals are logged on the `bridge.security` logger:
- `auth_refused` (remote caller, proxy misconfiguration, unknown or inactive user)
- `cross_site_blocked`
- `access_denied` (page permission 403)

## Migration and configuration

No SQL migration is required. The new optional settings and their defaults:

| Setting | Default | Purpose |
|---|---|---|
| `AUTH_CACHE_SECONDS` | `30` | Access cache lifetime; `0` disables |
| `AUTH_TEST_CLIENTS` | empty | Test PCs allowed to use `development_header` |
| `ALLOWED_ORIGINS` | empty | Extra sites allowed to write through browsers |
| `SECURITY_HSTS` | off | `1` sends HSTS even without `X-Forwarded-Proto` |

## Deployment
1. Deploy `core/` (new file `core/security.py`) from the same commit as `webapp/dist`.
2. Restart the API, including its worker processes.
3. On a VM that uses the company sign-in, keep `AUTH_MODE=trusted_proxy`. Optionally set `SECURITY_HSTS=1`, since the VM is HTTPS-only.
4. Users hard-refresh.

## Verification
```powershell
python tests/python/security_hardening_contract.py      # 22 tests: guard, headers, local modes, cache (also in CI)
python tests/python/administrator_workspace_contract.py # user/role saves with the cache (desktop DB)
curl.exe -s -D - -o NUL https://<server>/workbench/   # expect content-security-policy, x-frame-options
curl.exe -s -X POST -H "Sec-Fetch-Site: cross-site" -H "Origin: https://example.com" https://<server>/api/preferences   # expect 403
```
Checked on the desktop:
- A Chrome walk through 28 workbench pages and a Recipe Sheet showed no policy violations.
- Excel-style requests without browser headers still pass the guard.
- The other Python contracts give the same results as before the change.
