# nomcci-locale-worker

Public locale service for detecting the best language and regional metadata for a request.

The service currently supports English and Spanish. It is designed to be public for read-only locale detection, while language preference cookies are reserved for Nomcci services.

## Endpoints

### `GET /api/locale`

Returns language and region metadata for the current request.

Query parameters:

- `path`: optional route path used to detect an explicit language prefix such as `/en/` or `/es/`.

Example:

```bash
curl "https://locale.nomcci.com/api/locale?path=/es/"
```

Response:

```json
{
  "language": "es",
  "locale": "es-ES",
  "country": "MX",
  "region": "MX",
  "source": "path",
  "supportedLanguages": ["en", "es"]
}
```

Detection priority:

1. Explicit route prefix: `/en/` or `/es/`
2. Saved `nomcci_lang` cookie
3. Cloudflare country metadata
4. `Accept-Language`
5. English default

This endpoint is public. Nomcci origins can call it with credentials so the shared `nomcci_lang` cookie is honored; non-Nomcci origins can still call it without credentials.

Responses are not publicly cached because language can depend on cookie, country, and `Accept-Language` values.

### `POST /api/locale`

Saves a user's preferred language with the shared Nomcci cookie.

Example:

```bash
curl -X POST "https://locale.nomcci.com/api/locale" \
  -H "content-type: application/json" \
  -d '{"language":"es"}'
```

This endpoint is intended for Nomcci services only. It sets `nomcci_lang` on `.nomcci.com`, allowing Nomcci services under that domain to share the user's preferred language.

Browsers do not allow arbitrary third-party sites to use this cookie flow as a general public preference store. External consumers should call `GET /api/locale` for detection and store their own preference locally if needed.

### `GET /health`

Returns a lightweight health response for Nomcci Status.

```json
{"name":"nomcci-locale-worker","status":"ok"}
```

## Public Usage

Use `GET /api/locale` when you need a simple signal for language, country, region, or future locale metadata.

The response should be treated as a best-effort hint. Users should still be allowed to manually choose their preferred language in the consuming application.

## Nomcci Usage

Nomcci public pages should:

- Prefer `/en/` and `/es/` routes for SEO and sharing.
- Call `GET /api/locale` for initial detection.
- Use `POST /api/locale` when the user changes language so `nomcci_lang` is shared across Nomcci services.
- Keep a small local fallback when running outside `.nomcci.com`.

Country detection uses Cloudflare country metadata with a small ISO country-to-language map for supported languages. Because the service currently supports only English and Spanish, the map explicitly routes Spanish-speaking countries such as `CO`, `MX`, `ES`, `AR`, and others to Spanish, then falls back to `Accept-Language` and English.

## Development

```bash
npm install
npm run typecheck
npx wrangler deploy
```

Production endpoint:

```text
https://locale.nomcci.com/api/locale
```
