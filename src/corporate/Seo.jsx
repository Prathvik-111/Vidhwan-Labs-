import { Helmet } from "react-helmet-async";
import { SITE_URL } from "./content.js";

/** Title, description, canonical, Open Graph, Twitter and robots for every public route (contract §13). */
export function Seo({ title, description, path, image = "/og-default.png", type = "website", noindex = false, jsonLd = null }) {
  const canonical = `${SITE_URL}${path === "/" ? "/" : path}`;
  const imageUrl = image.startsWith("http") ? image : `${SITE_URL}${image}`;
  return (
    <Helmet prioritizeSeoTags>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={canonical} />
      <meta name="robots" content={noindex ? "noindex, nofollow" : "index, follow"} />
      <meta property="og:site_name" content="Vidhwan Techno Solutions" />
      <meta property="og:type" content={type} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={canonical} />
      <meta property="og:image" content={imageUrl} />
      <meta property="og:image:alt" content="Vidhwan Techno Solutions" />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={title} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={imageUrl} />
      {jsonLd && <script type="application/ld+json">{JSON.stringify(jsonLd)}</script>}
    </Helmet>
  );
}

/** Organisation schema with only facts the business has verified (name, URL, logo). */
export const organisationJsonLd = {
  "@context": "https://schema.org",
  "@type": "Organization",
  name: "Vidhwan Techno Solutions",
  url: SITE_URL,
  logo: `${SITE_URL}/icons/pwa-512x512.png`,
};
