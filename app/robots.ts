import type { MetadataRoute } from "next";

/** Keep the console out of crawlers; it is a private staff surface, not a page. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/control-center"] }],
  };
}
