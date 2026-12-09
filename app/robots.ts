import type { MetadataRoute } from "next";

/** Keep the console out of crawlers; it is a private staff surface, not a page.
 *  Static so the Android export can prerender it alongside the manifest. */
export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/control-center"] }],
  };
}
