import type { Metadata } from "next";
import {
  getPublicSite,
  getPublicSiteOrNotFound,
  bookingSubscribed,
  whatsappLink,
} from "@/lib/providers/public-site";
import { googleFontsHref, themeStyle } from "@/lib/theme";
import { asLayoutVariant } from "@/lib/site/sections";
import { SiteHeader, type NavItem } from "@/components/public/SiteHeader";
import { SiteFooter } from "@/components/public/SiteFooter";
import { SiteTabBar, type TabItem } from "@/components/public/SiteTabBar";
import { WhatsAppButton } from "@/components/public/WhatsAppButton";
import { siteUrl } from "@/lib/providers/site-url";
import { siteBasePath } from "@/lib/providers/site-base";
import { siteHref } from "@/lib/providers/site-href";

type Params = { slug: string };

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { slug } = await params;
  const site = await getPublicSite(slug);

  if (!site) return { title: "Page introuvable" };

  const title =
    site.siteSettings?.seoTitle?.trim() ||
    `${site.businessName}${site.city ? `, ${site.city}` : ""}`;

  const description =
    site.siteSettings?.seoDescription?.trim() ||
    site.tagline ||
    site.description?.slice(0, 160) ||
    `Réservez en ligne chez ${site.businessName}.`;

  const image = site.siteSettings?.ogImageUrl || site.coverImageUrl || site.logoUrl;
  const canonical = siteUrl(site);

  return {
    title,
    description,
    alternates: { canonical },
    openGraph: {
      type: "website",
      title,
      description,
      url: canonical,
      siteName: site.businessName,
      locale: "fr_FR",
      images: image ? [{ url: image }] : undefined,
    },
    twitter: {
      card: image ? "summary_large_image" : "summary",
      title,
      description,
      images: image ? [image] : undefined,
    },
  };
}

export default async function ProviderSiteLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<Params>;
}) {
  const { slug } = await params;
  const site = await getPublicSiteOrNotFound(slug);

  // "" on her own domain, "/{slug}" on the platform, so every link below is
  // written once and lands right on both.
  const base = await siteBasePath(site);
  const settings = site.siteSettings;
  const bookingEnabled =
    bookingSubscribed(site) &&
    (settings?.showBooking ?? true) &&
    (site.bookingSettings?.bookingEnabled ?? true) &&
    site.services.some((service) => service.priceType !== "QUOTE_ONLY");

  // Prestations and réalisations are real pages now, so they lead the menu.
  // The remaining entries stay as anchors on the home page.
  const nav: NavItem[] = [
    settings?.showServices !== false && site.services.length > 0
      ? { href: siteHref(base, "/prestations"), label: "Prestations" }
      : null,
    settings?.showRealisations !== false && site.galleryImages.length > 0
      ? { href: siteHref(base, "/realisations"), label: "Réalisations" }
      : null,
    settings?.showAbout !== false
      ? { href: siteHref(base, "#a-propos"), label: "À propos" }
      : null,
    settings?.showHours !== false
      ? { href: siteHref(base, "#horaires"), label: "Horaires" }
      : null,
    settings?.showFaq !== false && site.faqItems.length > 0
      ? { href: siteHref(base, "#faq"), label: "FAQ" }
      : null,
    settings?.showContact !== false
      ? { href: siteHref(base, "#contact"), label: "Contact" }
      : null,
  ].filter((item): item is NavItem => item !== null);

  // The phone's bottom bar: the places worth a thumb, booking in the middle.
  const tabs: TabItem[] = [
    { href: siteHref(base), label: "Accueil", icon: "home" as const },
    settings?.showServices !== false && site.services.length > 0
      ? { href: siteHref(base, "/prestations"), label: "Prestations", icon: "services" as const }
      : null,
    bookingEnabled
      ? { href: siteHref(base, "/reservation"), label: "Réserver", icon: "booking" as const }
      : null,
    settings?.showRealisations !== false && site.galleryImages.length > 0
      ? { href: siteHref(base, "/realisations"), label: "Réalisations", icon: "gallery" as const }
      : null,
    settings?.showContact !== false
      ? { href: siteHref(base, "#contact"), label: "Contact", icon: "contact" as const }
      : null,
  ].filter((item): item is TabItem => item !== null);

  const whatsapp = whatsappLink(site);
  const fontsHref = googleFontsHref(site.theme);

  return (
    <div
      style={themeStyle(site.theme)}
      // The chosen layout, read by the stylesheet. Until now this setting was
      // saved and never looked at, so every site came out the same shape.
      data-layout={asLayoutVariant(site.theme?.layoutVariant)}
      className="site-shell"
    >
      {fontsHref ? (
        <>
          <link rel="preconnect" href="https://fonts.googleapis.com" />
          <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
          <link rel="stylesheet" href={fontsHref} />
        </>
      ) : null}

      <a href="#contenu" className="skip-link">
        Aller au contenu
      </a>

      <SiteHeader
        businessName={site.businessName}
        logoUrl={site.logoUrl}
        homeHref={siteHref(base)}
        bookingHref={siteHref(base, "/reservation")}
        nav={nav}
        bookingEnabled={bookingEnabled}
      />

      <main id="contenu" className="site-main">{children}</main>

      <SiteFooter site={site} base={base} />

      <SiteTabBar items={tabs} homeHref={siteHref(base)} />

      {whatsapp ? <WhatsAppButton href={whatsapp} /> : null}
    </div>
  );
}
