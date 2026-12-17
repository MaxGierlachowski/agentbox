/** Boxes live at `<name>.<BOX_DOMAIN>` (wrangler var BOX_DOMAIN of apps/cloud). */
export const BOX_DOMAIN = process.env.NEXT_PUBLIC_BOX_DOMAIN ?? "box.agentbox.mxgi.io"

/**
 * Where "Support" and "Contact support" go. Change it here (or with NEXT_PUBLIC_SUPPORT_EMAIL at
 * build time); every support link in the panel uses SUPPORT_URL.
 */
export const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "support@mxgi.io"
export const SUPPORT_URL = `mailto:${SUPPORT_EMAIL}`

/** "Docs" in the panel header: the public landing page. */
export const DOCS_URL = "https://agentbox.mxgi.io"
