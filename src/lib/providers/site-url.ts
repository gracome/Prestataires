import type { Plan, PlanFeature, ProviderStatus } from "@prisma/client";
import { hasFeature } from "@/lib/auth/features";
import { appUrl } from "@/lib/env";

/**
 * The public address of one provider's site.
 *
 * A provider who has bought the custom domain module and pointed her DNS at
 * the platform is served on her own address: the middleware rewrites the host
 * to her slug without the visitor ever seeing it. But a rewrite only covers
 * the addresses somebody types or clicks. Every absolute URL the platform
 * *writes* — a canonical tag, a sitemap entry, the button in a confirmation
 * email — was still built from the platform host plus the slug, so a client
 * paying for her own address kept sending her customers to ours, and search
 * engines were told the slug URL was the real one.
 *
 * This is the single place that answers "where does her site live", so the
 * two cannot drift apart again.
 *
 * Three conditions, all required:
 *
 *  - the domain is recorded, which the settings form does;
 *  - the module is still paid for, because removing it from the subscription
 *    does not erase the column, and a name left behind must not keep
 *    redirecting her traffic;
 *  - the account is ACTIVE, which is what the host lookup itself demands, so
 *    a draft or suspended site that answered on its own domain would be a
 *    dead link rather than a page.
 *
 * Anything else keeps the platform address, which always works.
 */

export type SiteHost = Readonly<{
  slug: string;
  status: ProviderStatus;
  customDomain: string | null;
  plan: Plan;
  extraModules: PlanFeature[];
}>;

/** Her own host, or null when the site is served on the platform's. */
export function customSiteHost(provider: SiteHost): string | null {
  if (provider.status !== "ACTIVE") return null;
  if (!provider.customDomain) return null;
  if (!hasFeature(provider, "CUSTOM_DOMAIN")) return null;
  return provider.customDomain;
}

/**
 * An absolute URL into one provider's public site.
 *
 * `path` is the part after the site root, with no slug in it: `siteUrl(p)` is
 * the home page and `siteUrl(p, "/reservation")` the booking page.
 *
 * Only the public site moves. A booking's own page lives at /reservation/
 * <token>, which the middleware holds back on the platform host because it
 * belongs to no single provider, so those links go on using appUrl.
 */
/**
 * An absolute URL on the host her site is served from, path unchanged.
 *
 * For the handful of pages that answer at the same path on every host rather
 * than under a slug: a booking's own page at /reservation/{token}, which the
 * middleware holds back because it belongs to a customer and not to a site.
 * Those pages still answer on her domain, so a client who booked on
 * mon-salon.com should not be handed a link back to ours.
 */
export function siteHostUrl(provider: SiteHost, path: string): string {
  const host = customSiteHost(provider);
  const tail = path.startsWith("/") ? path : `/${path}`;

  if (!host) return appUrl(tail);
  return `https://${host}${tail}`;
}

export function siteUrl(provider: SiteHost, path = ""): string {
  const tail = !path || path === "/" ? "" : path.startsWith("/") ? path : `/${path}`;
  const host = customSiteHost(provider);

  if (!host) return appUrl(`/${provider.slug}${tail}`);
  return `https://${host}${tail || "/"}`;
}
