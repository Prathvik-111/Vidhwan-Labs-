import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// Build targets (contract §2: two independently deployable apps):
//   vite build --mode corporate  -> dist/corporate  (public, CMS-led site; no coach code shipped)
//   vite build --mode coach      -> dist/coach      (authenticated multi-tenant PWA)
//   vite / vite build            -> "all" (local development: both apps on one origin)
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const target = env.VITE_APP_TARGET || (mode === "corporate" || mode === "coach" ? mode : "all");
  const withPwa = target !== "corporate" && mode !== "test";

  return {
    define: { __APP_TARGET__: JSON.stringify(target) },
    plugins: [
      react(),
      withPwa && VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["favicon.svg", "robots.txt", "icons/apple-touch-icon.png"],
        manifest: {
          name: "Vidhwan Labs",
          short_name: "Vidhwan Labs",
          description: "Personal AI-assisted coaching: assess, plan, practise and track progress.",
          start_url: "/app",
          scope: "/",
          display: "standalone",
          theme_color: "#102B46",
          background_color: "#F4F7F8",
          icons: [
            { src: "/icons/pwa-192x192.png", sizes: "192x192", type: "image/png" },
            { src: "/icons/pwa-512x512.png", sizes: "512x512", type: "image/png" },
            { src: "/icons/pwa-512x512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          ],
        },
        workbox: {
          navigateFallback: "/index.html",
          navigateFallbackDenylist: [/^\/api\//],
          globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
          globIgnores: ["**/mock-server-*.js", "**/og-default.png"],
          // Never cache authenticated API data in the service worker.
          runtimeCaching: [{ urlPattern: /\/api\//, handler: "NetworkOnly" }],
        },
      }),
    ].filter(Boolean),
    build: {
      outDir: target === "all" ? "dist" : `dist/${target}`,
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes("node_modules")) return undefined;
            if (id.includes("framer-motion")) return "motion";
            if (id.includes("lucide-react")) return "icons";
            if (id.includes("i18next")) return "i18n";
            if (id.includes("react-dom") || id.includes("react-router") || id.includes("/react/")) return "react-vendor";
            return undefined;
          },
        },
      },
    },
    server: {
      proxy: {
        "/api/v1/public": {
          target: env.VITE_CORPORATE_API_PROXY || "http://localhost:8000",
          changeOrigin: true,
        },
      },
    },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["./src/test/setup.js"],
      include: ["src/**/*.test.{js,jsx}"],
      css: false,
    },
  };
});
