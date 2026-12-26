import { join } from "node:path"
import { type Bundle, type CatalogItem, translateCatalog } from "@workspace/contract"
import { validateCatalog } from "../../scripts/catalog-validate"

/** The real curated catalog from `catalog/` (items + bundles), loaded once at start. */
const result = await validateCatalog(join(import.meta.dir, "../.."))
if (result.errors.length) {
  console.warn(`catalog has ${result.errors.length} validation errors; the mock uses it anyway`)
}

const { items, bundles, de } = result
const indexed = (c: { items: CatalogItem[]; bundles: Bundle[] }) => ({
  ...c,
  byId: new Map(c.items.map((i) => [i.id, i])),
  base: c.bundles.find((b) => b.id === "base"),
})
const english = indexed({ items, bundles })
const german = de ? indexed(translateCatalog({ items, bundles }, de)) : english

/** The catalog in the owner's language. */
export const catalogIn = (language: string) => (language === "German" ? german : english)

export const bundleIds = (b: Bundle) => [...b.skills, ...b.mcps, ...b.clis]
