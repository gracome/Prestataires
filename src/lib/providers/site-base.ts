import { headers } from "next/headers";
import { customSiteHost, type SiteHost } from "./site-url";

/**
 * The prefix every link inside one provider's site carries.
 *
 * Her pages live under /{slug} on the platform, and the middleware rewrites
 * her own domain onto those same routes. The rewrite is invisible, but the
 * links were not: a visitor landing on mon-salon.com clicked "Prestations"
 * and arrived at mon-salon.com/chez-ama/prestations. The slug she pays not to
 * see came back at the first click, and the same page then answered at two
 * addresses.
 *
 * On her own host the prefix is empty, so a link is simply /prestations.
 * Everywhere else it stays /{slug}.
 *
 * The request headers are only read when she has a domain at all. Reading
 * them opts a route out of the full route cache, and there is no reason to
 * pay that for the providers served on the platform address, which is almost
 * everybody.
 */
export async function siteBasePath(provider: SiteHost): Promise<string> {
  const own = customSiteHost(provider);
  if (!own) return `/${provider.slug}`;

  const incoming = (await headers()).get("host");
  if (!incoming) return `/${provider.slug}`;

  return bare(incoming) === bare(own) ? "" : `/${provider.slug}`;
}

function bare(host: string): string {
  return host.toLowerCase().split(":")[0].replace(/^www\./, "");
}
