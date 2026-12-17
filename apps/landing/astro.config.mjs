import react from "@astrojs/react"
import sitemap from "@astrojs/sitemap"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "astro/config"

// Static marketing site. React only renders shadcn components at build time:
// no component gets a client:* directive, so no React ships to the browser.
export default defineConfig({
  site: "https://agentbox.mxgi.io",
  output: "static",
  trailingSlash: "always",
  build: { inlineStylesheets: "always" },
  // Astro writes a CSP meta tag with hashes for every inline script and style.
  security: { csp: true },
  integrations: [react(), sitemap()],
  vite: { plugins: [tailwindcss()] },
})
