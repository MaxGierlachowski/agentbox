/** Boxes live at `<name>.<BOX_DOMAIN>` (wrangler var BOX_DOMAIN of apps/cloud). */
export const BOX_DOMAIN = process.env.NEXT_PUBLIC_BOX_DOMAIN ?? "box.agentbox.mxgi.io"

export const SUPPORT_EMAIL = "support@mxgi.io"
export const SUPPORT_URL = `mailto:${SUPPORT_EMAIL}`
export const DOCS_URL = "https://github.com/MaxGierlachowski/agentbox#readme"
