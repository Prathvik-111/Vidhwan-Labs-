// Generates public/sitemap.xml and public/robots.txt from the route list and CMS content.
// Only published, indexable articles are included; drafts and sample content are never listed.
// Usage: VITE_SITE_URL=https://www.example.com node scripts/generate-seo.mjs
import { writeFileSync } from "node:fs";
import { insightArticles, isIndexable, labsProducts, SITE_URL } from "../src/corporate/content.js";

const site = (process.env.VITE_SITE_URL || SITE_URL).replace(/\/+$/, "");
const staticRoutes = [
  ["/", "weekly", "1.0"], ["/about", "monthly", "0.8"], ["/labs", "monthly", "0.8"], ["/labs/about", "monthly", "0.6"], ["/labs/products", "monthly", "0.7"],
  ["/labs/projects", "monthly", "0.6"], ["/labs/institutions", "monthly", "0.6"], ["/learning", "monthly", "0.8"], ["/hr-consulting", "monthly", "0.8"],
  ["/insights", "weekly", "0.7"], ["/contact", "yearly", "0.6"], ["/privacy", "yearly", "0.3"], ["/terms", "yearly", "0.3"],
];
const routes = [
  ...staticRoutes,
  ...labsProducts.map((product) => [`/labs/products/${product.slug}`, "monthly", "0.6"]),
  ...insightArticles.filter(isIndexable).map((article) => [`/insights/${article.slug}`, "monthly", "0.6", article.publishedAt]),
];

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${routes.map(([path, freq, priority, lastmod]) => `  <url>
    <loc>${site}${path}</loc>${lastmod ? `\n    <lastmod>${lastmod.slice(0, 10)}</lastmod>` : ""}
    <changefreq>${freq}</changefreq>
    <priority>${priority}</priority>
  </url>`).join("\n")}
</urlset>
`;

const robots = `User-agent: *
Allow: /
# Authenticated coaching app (deployed separately in production) must never be indexed
Disallow: /app/
Disallow: /login
Disallow: /signup
Disallow: /forgot-password
Disallow: /reset-password
Disallow: /invite/

Sitemap: ${site}/sitemap.xml
`;

writeFileSync(new URL("../public/sitemap.xml", import.meta.url), xml);
writeFileSync(new URL("../public/robots.txt", import.meta.url), robots);
console.log(`sitemap: ${routes.length} URLs for ${site}`);
