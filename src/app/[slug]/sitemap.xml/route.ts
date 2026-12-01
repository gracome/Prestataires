import {
  bookingSubscribed,
  getPublicSite,
  serviceFamilies,
  type PublicSite,
} from "@/lib/providers/public-site";
import { siteUrl } from "@/lib/providers/site-url";
import { env } from "@/lib/env";

/**
 * The map of one provider's site.
 *
 * The platform's own sitemap names every provider's home page and nothing
 * else, which is the right thing for a crawler arriving at our root and the
 * wrong thing for one arriving at hers: her prestations, her categories and
 * her portfolio were nowhere. Served on her domain, this lists the pages she
 * actually has, each at the address she pays for.
 *
 * Only pages a visitor can reach are listed. A section she has switched off
 * still renders at its URL, but advertising it would send crawlers to a page
 * she has decided is not part of her site.
 */

export const dynamic = "force-dynamic";

type Entry = { path: string; changefreq: string; priority: string; lastmod?: Date };

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const site = await getPublicSite(slug);

  if (!site || site.slug === env().DEMO_SLUG) {
    return new Response("Not found", { status: 404 });
  }

  const body = entriesFor(site)
    .map((entry) => {
      const parts = [
        `    <loc>${escapeXml(siteUrl(site, entry.path))}</loc>`,
        entry.lastmod
          ? `    <lastmod>${entry.lastmod.toISOString().slice(0, 10)}</lastmod>`
          : null,
        `    <changefreq>${entry.changefreq}</changefreq>`,
        `    <priority>${entry.priority}</priority>`,
      ].filter((part): part is string => part !== null);

      return `  <url>\n${parts.join("\n")}\n  </url>`;
    })
    .join("\n");

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    body,
    "</urlset>",
    "",
  ].join("\n");

  return new Response(xml, {
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=3600",
    },
  });
}

function entriesFor(site: PublicSite): Entry[] {
  const settings = site.siteSettings;

  const showsServices = settings?.showServices !== false && site.services.length > 0;
  const showsGallery =
    settings?.showRealisations !== false && site.galleryImages.length > 0;

  // The same rule the menu and the booking button are drawn from, so the map
  // cannot offer a slot where the site offers none.
  const booking =
    bookingSubscribed(site) &&
    (settings?.showBooking ?? true) &&
    (site.bookingSettings?.bookingEnabled ?? true) &&
    site.services.some((service) => service.priceType !== "QUOTE_ONLY");

  const entries: Entry[] = [
    { path: "/", changefreq: "weekly", priority: "1.0", lastmod: site.updatedAt },
  ];

  if (booking) {
    entries.push({ path: "/reservation", changefreq: "weekly", priority: "0.9" });
  }

  if (showsServices) {
    entries.push({ path: "/prestations", changefreq: "weekly", priority: "0.8" });

    // A category page, then the prestations inside it. These are the pages
    // that answer a search for one treatment by name, which is the search
    // worth winning.
    for (const family of serviceFamilies(site)) {
      entries.push({
        path: `/prestations/categorie/${family.slug}`,
        changefreq: "monthly",
        priority: "0.7",
      });
    }

    for (const service of site.services) {
      entries.push({
        path: `/prestations/${service.slug}`,
        changefreq: "monthly",
        priority: "0.7",
        lastmod: service.updatedAt,
      });
    }
  }

  if (showsGallery) {
    entries.push({ path: "/realisations", changefreq: "weekly", priority: "0.6" });
  }

  return entries;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
