import { describe, expect, it } from "vitest";
import {
  customSiteHost,
  siteHostUrl,
  siteUrl,
  type SiteHost,
} from "@/lib/providers/site-url";

/**
 * Where a provider's site lives.
 *
 * The middleware already served a bought domain, but every absolute URL the
 * platform wrote down kept naming the platform: the canonical tag, the
 * sitemap, the button in a confirmation email. A client was paying for her
 * own address and her customers were still being sent to ours.
 *
 * What is pinned here is the three conditions. Each one is a way the address
 * can be present in the database and still be the wrong thing to print.
 */

const BASE: SiteHost = {
  slug: "chez-ama",
  status: "ACTIVE",
  customDomain: "chez-ama.com",
  plan: "ESSENTIEL",
  extraModules: ["CUSTOM_DOMAIN"],
};

describe("siteUrl", () => {
  it("serves the platform address when nothing was bought", () => {
    const plain: SiteHost = { ...BASE, customDomain: null, extraModules: [] };

    expect(siteUrl(plain)).toBe("http://localhost:3000/chez-ama");
    expect(siteUrl(plain, "/reservation")).toBe(
      "http://localhost:3000/chez-ama/reservation",
    );
  });

  it("serves her own address once the module is paid for", () => {
    expect(siteUrl(BASE)).toBe("https://chez-ama.com/");
    expect(siteUrl(BASE, "/prestations")).toBe("https://chez-ama.com/prestations");
  });

  it("keeps the www the registrar gave, rather than inventing one", () => {
    const wide = { ...BASE, customDomain: "www.chez-ama.com" };

    expect(siteUrl(wide)).toBe("https://www.chez-ama.com/");
  });

  // A subscription can lose the module while the column keeps the name. The
  // DNS may still point here, but we must stop printing an address we no
  // longer sell her.
  it("falls back when the module is no longer in the subscription", () => {
    const lapsed = { ...BASE, extraModules: [] };

    expect(customSiteHost(lapsed)).toBeNull();
    expect(siteUrl(lapsed)).toBe("http://localhost:3000/chez-ama");
  });

  // The host lookup answers for ACTIVE accounts only, so printing the domain
  // of a draft or suspended site would hand out a dead link.
  it("falls back while the account is not active", () => {
    expect(siteUrl({ ...BASE, status: "DRAFT" })).toBe(
      "http://localhost:3000/chez-ama",
    );
    expect(siteUrl({ ...BASE, status: "SUSPENDED" })).toBe(
      "http://localhost:3000/chez-ama",
    );
  });

  it("treats an empty path and a lone slash as the home page", () => {
    expect(siteUrl(BASE, "")).toBe("https://chez-ama.com/");
    expect(siteUrl(BASE, "/")).toBe("https://chez-ama.com/");
  });

  it("accepts a path without its leading slash", () => {
    expect(siteUrl(BASE, "devis")).toBe("https://chez-ama.com/devis");
  });
});

/**
 * A booking's own page answers at the same path on every host, because it
 * belongs to a customer and not to a site. Only the host may change, and the
 * slug must never be pushed in front of it.
 */
describe("siteHostUrl", () => {
  const plain: SiteHost = { ...BASE, customDomain: null, extraModules: [] };

  it("keeps the path and moves only the host", () => {
    expect(siteHostUrl(BASE, "/reservation/abc")).toBe(
      "https://chez-ama.com/reservation/abc",
    );
    expect(siteHostUrl(plain, "/reservation/abc")).toBe(
      "http://localhost:3000/reservation/abc",
    );
  });

  it("never inserts the slug", () => {
    expect(siteHostUrl(plain, "/reservation/abc")).not.toContain("chez-ama");
  });

  it("carries the query string through", () => {
    expect(siteHostUrl(BASE, "/reservation/abc?paiement=retour")).toBe(
      "https://chez-ama.com/reservation/abc?paiement=retour",
    );
  });

  it("falls back on the same three conditions", () => {
    expect(siteHostUrl({ ...BASE, extraModules: [] }, "/reservation/abc")).toBe(
      "http://localhost:3000/reservation/abc",
    );
    expect(siteHostUrl({ ...BASE, status: "DRAFT" }, "/reservation/abc")).toBe(
      "http://localhost:3000/reservation/abc",
    );
  });
});
