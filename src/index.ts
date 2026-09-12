type Language = "en" | "es";

interface LocalePayload {
  language: Language;
  locale: "en-US" | "es-ES";
  country: string | null;
  region: string | null;
  source: "path" | "cookie" | "country" | "accept-language" | "default" | "manual";
  supportedLanguages: Language[];
}

const COOKIE_NAME = "nomcci_lang";
const COOKIE_MAX_AGE_SECONDS = 31_536_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 120;
const SUPPORTED_LANGUAGES: Language[] = ["en", "es"];
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();
const COUNTRY_LANGUAGE: Record<string, Language> = {
  AR: "es",
  BO: "es",
  CL: "es",
  CO: "es",
  CR: "es",
  CU: "es",
  DO: "es",
  EC: "es",
  ES: "es",
  GQ: "es",
  GT: "es",
  HN: "es",
  MX: "es",
  NI: "es",
  PA: "es",
  PE: "es",
  PR: "es",
  PY: "es",
  SV: "es",
  UY: "es",
  VE: "es",
};

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return corsResponse(request);

    const rateLimit = checkRateLimit(request);
    if (!rateLimit.allowed) {
      return json(
        { error: "Too many requests", retryAfter: rateLimit.retryAfter },
        request,
        corsMode(request),
        {
          "cache-control": "no-store",
          "retry-after": String(rateLimit.retryAfter),
          "x-ratelimit-limit": String(RATE_LIMIT_MAX_REQUESTS),
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Math.ceil(rateLimit.resetAt / 1000)),
        },
        429,
      );
    }

    if (request.method === "GET" && url.pathname === "/api/locale") {
      return json(resolveLocale(request, url.searchParams.get("path") || undefined), request, "public", {
        "cache-control": "no-store",
      });
    }

    if (request.method === "POST" && url.pathname === "/api/locale") {
      if (!isPrivateRequestAllowed(request)) {
        return json({ error: "Origin not allowed" }, request, "private", { "cache-control": "no-store" }, 403);
      }
      return saveLocale(request);
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ name: "nomcci-locale-worker", status: "ok" }, request, "public", {
        "cache-control": "no-store",
      });
    }

    return json({ error: "Not found" }, request, corsMode(request), {}, 404);
  },
};

function checkRateLimit(request: Request): { allowed: true } | { allowed: false; retryAfter: number; resetAt: number } {
  const now = Date.now();
  const key = getClientKey(request);
  const bucket = rateLimitBuckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    cleanupRateLimitBuckets(now);
    return { allowed: true };
  }

  bucket.count += 1;
  if (bucket.count <= RATE_LIMIT_MAX_REQUESTS) return { allowed: true };

  return {
    allowed: false,
    retryAfter: Math.ceil((bucket.resetAt - now) / 1000),
    resetAt: bucket.resetAt,
  };
}

function getClientKey(request: Request): string {
  return request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

function cleanupRateLimitBuckets(now: number): void {
  if (rateLimitBuckets.size < 5_000) return;

  for (const [key, bucket] of rateLimitBuckets) {
    if (bucket.resetAt <= now) rateLimitBuckets.delete(key);
  }
}

async function saveLocale(request: Request): Promise<Response> {
  let body: { language?: string } = {};
  try {
    body = (await request.json()) as { language?: string };
  } catch {
    return json({ error: "Invalid JSON body" }, request, "private", {}, 400);
  }

  const language = normalizeLanguage(body.language);
  if (!language) return json({ error: "Unsupported language" }, request, "private", {}, 400);

  return json(buildLocale(language, "manual", request), request, "private", {
    "cache-control": "no-store",
    "set-cookie": `${COOKIE_NAME}=${language}; Domain=.nomcci.com; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; SameSite=Lax; Secure`,
  });
}

function resolveLocale(request: Request, path?: string): LocalePayload {
  const pathLanguage = getLanguageFromPath(path || new URL(request.url).pathname);
  if (pathLanguage) return buildLocale(pathLanguage, "path", request);

  const cookieLanguage = getCookieLanguage(request.headers.get("cookie") || "");
  if (cookieLanguage) return buildLocale(cookieLanguage, "cookie", request);

  const country = getCountry(request);
  const countryLanguage = country ? COUNTRY_LANGUAGE[country] : null;
  if (countryLanguage) return buildLocale(countryLanguage, "country", request);

  const acceptedLanguage = getAcceptedLanguage(request.headers.get("accept-language") || "");
  if (acceptedLanguage) return buildLocale(acceptedLanguage, "accept-language", request);

  return buildLocale("en", "default", request);
}

function buildLocale(language: Language, source: LocalePayload["source"], request: Request): LocalePayload {
  const country = getCountry(request);
  const region = request.cf?.region;
  return {
    language,
    locale: language === "es" ? "es-ES" : "en-US",
    country,
    region: typeof region === "string" && region ? region : null,
    source,
    supportedLanguages: SUPPORTED_LANGUAGES,
  };
}

function getLanguageFromPath(pathname: string): Language | null {
  const segment = pathname.split("/").filter(Boolean)[0];
  return normalizeLanguage(segment);
}

function getCookieLanguage(cookieHeader: string): Language | null {
  const match = cookieHeader.match(/(?:^|;\s*)nomcci_lang=(en|es)(?:;|$)/);
  return normalizeLanguage(match?.[1]);
}

function getAcceptedLanguage(header: string): Language | null {
  const accepted = header
    .split(",")
    .map((entry, index) => {
      const [tag, ...parameters] = entry.trim().toLowerCase().split(";");
      const qualityParameter = parameters.find((parameter) => parameter.trim().startsWith("q="));
      const quality = qualityParameter ? Number(qualityParameter.trim().slice(2)) : 1;
      return {
        language: normalizeLanguage(tag.split("-")[0]),
        quality: Number.isFinite(quality) ? quality : 0,
        index,
      };
    })
    .filter((entry) => entry.language && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);

  return accepted[0]?.language || null;
}

function getCountry(request: Request): string | null {
  const country = request.cf?.country || request.headers.get("cf-ipcountry");
  return typeof country === "string" && /^[A-Za-z]{2}$/.test(country) ? country.toUpperCase() : null;
}

function normalizeLanguage(language: string | undefined | null): Language | null {
  return language === "en" || language === "es" ? language : null;
}

function json(body: unknown, request: Request, mode: "public" | "private", headers: HeadersInit = {}, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...corsHeaders(request, mode),
      ...headers,
    },
  });
}

function corsResponse(request: Request): Response {
  const mode = corsMode(request);
  if (mode === "private" && !isPrivateRequestAllowed(request)) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders(request, mode),
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type, accept",
      "access-control-max-age": "86400",
    },
  });
}

function corsMode(request: Request): "public" | "private" {
  const url = new URL(request.url);
  const method = request.method === "OPTIONS" ? request.headers.get("access-control-request-method") : request.method;
  return method === "POST" && url.pathname === "/api/locale" ? "private" : "public";
}

function isPrivateRequestAllowed(request: Request): boolean {
  const origin = request.headers.get("origin");
  return !origin || /^https:\/\/([a-z0-9-]+\.)*nomcci\.(com|top)$/i.test(origin);
}

function corsHeaders(request: Request, mode: "public" | "private"): HeadersInit {
  if (mode === "public") {
    const origin = request.headers.get("origin") || "";
    if (/^https:\/\/([a-z0-9-]+\.)*nomcci\.(com|top)$/i.test(origin)) {
      return {
        "access-control-allow-origin": origin,
        "access-control-allow-credentials": "true",
        vary: "origin, cookie, cf-ipcountry, accept-language",
      };
    }

    return {
      "access-control-allow-origin": "*",
      vary: "origin, cf-ipcountry, accept-language",
    };
  }

  const origin = request.headers.get("origin") || "";
  if (!isPrivateRequestAllowed(request) || !origin) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    vary: "origin, cookie, cf-ipcountry, accept-language",
  };
}
