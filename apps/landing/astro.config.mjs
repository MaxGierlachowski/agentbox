import { readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import react from "@astrojs/react"
import sitemap from "@astrojs/sitemap"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "astro/config"

// @astrojs/react always bundles its hydration client (_astro/client.*.js, ~190 KB) even
// though no page uses client:*. Delete every _astro/*.js no built file references.
const dropUnusedClientJs = {
  name: "drop-unused-client-js",
  hooks: {
    "astro:build:done": async ({ dir, logger }) => {
      const root = fileURLToPath(dir)
      const assets = join(root, "_astro")
      const scripts = (await readdir(assets).catch(() => [])).filter((f) => f.endsWith(".js"))
      if (!scripts.length) return
      const texts = new Map()
      for (const entry of await readdir(root, { recursive: true })) {
        if (/\.(html|js|css|xml|json)$/.test(entry))
          texts.set(entry, await readFile(join(root, entry), "utf8"))
      }
      for (const file of scripts) {
        const self = join("_astro", file)
        if ([...texts].some(([path, text]) => path !== self && text.includes(file))) continue
        await rm(join(assets, file))
        logger.info(`removed unreferenced _astro/${file}`)
      }
      if (!(await readdir(assets)).length) await rm(assets, { recursive: true })
    },
  },
}

// Static marketing site. React only renders shadcn components at build time:
// no component gets a client:* directive, so no React ships to the browser.
export default defineConfig({
  site: "https://agentbox.mxgi.io",
  output: "static",
  trailingSlash: "always",
  build: { inlineStylesheets: "always" },
  // Astro writes a CSP meta tag with hashes for every inline script and style.
  security: { csp: true },
  integrations: [react(), sitemap(), dropUnusedClientJs],
  vite: { plugins: [tailwindcss()] },
})
