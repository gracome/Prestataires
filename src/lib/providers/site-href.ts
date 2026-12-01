/**
 * One link inside a provider's site, built from her base path.
 *
 * The base is "" when the page is served on her own domain and "/{slug}" when
 * it is served on the platform's. siteBasePath() decides which, on the server;
 * this turns that answer into a href, and lives in a file of its own with no
 * imports so the client components that draw links can use it too.
 *
 * Two cases are easy to get wrong by hand. The home page is "" on her domain,
 * which is not a URL, so it becomes "/". And an anchor needs the home page in
 * front of it, or "#contact" clicked from the catalogue would scroll the
 * catalogue instead of going home.
 */
export function siteHref(base: string, path = "/"): string {
  if (path.startsWith("#")) return `${base || "/"}${path}`;
  if (path === "" || path === "/") return base || "/";
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}
