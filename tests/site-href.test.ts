import { describe, expect, it } from "vitest";
import { siteHref } from "@/lib/providers/site-href";

/**
 * Links inside a provider's site.
 *
 * Her pages live under /{slug} on the platform, and her own domain is
 * rewritten onto those same routes. The rewrite was invisible but the links
 * were not: a visitor landing on mon-salon.com clicked "Prestations" and
 * arrived at mon-salon.com/chez-ama/prestations.
 *
 * The base is "" on her domain and "/{slug}" everywhere else. What is pinned
 * here is the two cases that are easy to get wrong when the base is empty: an
 * empty string is not a URL, and an anchor with nothing in front of it stays
 * on the page it was clicked from.
 */

const PLATFORM = "/chez-ama";
const OWN = "";

describe("siteHref", () => {
  it("prefixes every link on the platform", () => {
    expect(siteHref(PLATFORM)).toBe("/chez-ama");
    expect(siteHref(PLATFORM, "/prestations")).toBe("/chez-ama/prestations");
    expect(siteHref(PLATFORM, "#contact")).toBe("/chez-ama#contact");
  });

  it("drops the slug on her own domain", () => {
    expect(siteHref(OWN, "/prestations")).toBe("/prestations");
    expect(siteHref(OWN, "/reservation?service=pose-gel")).toBe(
      "/reservation?service=pose-gel",
    );
  });

  // "" is not a URL. A href of "" reloads the current page, so the home link
  // would stop working on exactly the sites this was written for.
  it("writes the home page as a slash, never as nothing", () => {
    expect(siteHref(OWN)).toBe("/");
    expect(siteHref(OWN, "/")).toBe("/");
    expect(siteHref(OWN, "")).toBe("/");
  });

  // Clicked from the catalogue, "#contact" would scroll the catalogue. The
  // anchor has to carry the home page in front of it.
  it("sends an anchor to the home page", () => {
    expect(siteHref(OWN, "#contact")).toBe("/#contact");
    expect(siteHref(OWN, "#horaires")).toBe("/#horaires");
  });

  it("accepts a path without its leading slash", () => {
    expect(siteHref(OWN, "devis")).toBe("/devis");
    expect(siteHref(PLATFORM, "devis")).toBe("/chez-ama/devis");
  });
});
