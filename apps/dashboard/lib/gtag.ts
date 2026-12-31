/**
 * Google Analytics 4 (GA4) helper for Auction11 (apps/dashboard).
 *
 * PRIVACY RULES:
 * - NEVER send PII (name, email, phone number, user ID, tokens, or passwords).
 * - Only send aggregate or anonymized event properties.
 */

export const GA_MEASUREMENT_ID =
  process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID || "";

type EventParamValue = string | number | boolean | undefined;

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

const PII_KEYS = new Set([
  "name",
  "email",
  "phone",
  "mobile",
  "userid",
  "user_id",
  "uid",
  "firebaseuid",
  "token",
  "idtoken",
  "password",
]);

function sanitizeParams(
  params?: Record<string, EventParamValue>
): Record<string, string | number | boolean> | undefined {
  if (!params) return undefined;
  const clean: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    const normalized = key.toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (PII_KEYS.has(normalized)) continue;
    clean[key] = value;
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export function pageview(url: string): void {
  if (typeof window === "undefined" || typeof window.gtag !== "function") return;
  if (!GA_MEASUREMENT_ID) return;

  window.gtag("event", "page_view", {
    page_path: url,
    page_location: window.location.href,
    page_title: document.title,
  });
}

export function trackEvent(
  eventName: string,
  params?: Record<string, EventParamValue>
): void {
  if (typeof window === "undefined" || typeof window.gtag !== "function") return;
  if (!GA_MEASUREMENT_ID) return;

  const cleanParams = sanitizeParams(params);
  window.gtag("event", eventName, cleanParams);
}
