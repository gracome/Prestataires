import { getPublicSite } from "@/lib/providers/public-site";
import { siteUrl } from "@/lib/providers/site-url";
import { env } from "@/lib/env";

/**
 * Crawl rules for one provider's site.
 *
 * A provider served on her own domain was getting the platform's robots.txt,
 * because the middleware holds that path back. So her file forbade /dashboard
 * and /admin, which do not exist on her host, and pointed crawlers at the
 * platform's sitemap, which lists everybody's site but not her pages. Her own
 * rules are written here, and the middleware now sends /robots.txt on her
 * host to this route.
 *
 * It answers on the platform host too, at /{slug}/robots.txt, where it is
 * simply ignored: a crawler only ever reads the one at a host's root.
 */

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const site = await getPublicSite(slug);

  if (!site) {
    return new Response("User-agent: *\nDisallow: /\n", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  // The demonstration is a real provider row with invented content. Its pages
  // already carry noindex; this keeps it out of the index from the other end
  // as well, so a salon we made up never competes with a real one.
  const isDemo = site.slug === env().DEMO_SLUG;

  const lines = isDemo
    ? ["User-agent: *", "Disallow: /"]
    : [
        "User-agent: *",
        "Allow: /",
        // A quote is a form, and the page says noindex itself. Saying so here
        // too saves the crawl rather than the index.
        "Disallow: /devis",
        "",
        `Sitemap: ${siteUrl(site, "/sitemap.xml")}`,
      ];

  return new Response(`${lines.join("\n")}\n`, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}
