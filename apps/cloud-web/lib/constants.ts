/** Boxes live at `<name>.<BOX_DOMAIN>` (wrangler var BOX_DOMAIN of apps/cloud). */
export const BOX_DOMAIN = process.env.NEXT_PUBLIC_BOX_DOMAIN ?? "box.agentbox.mxgi.io"

/**
 * Where "Support" and "Contact support" go. Change it here (or with NEXT_PUBLIC_SUPPORT_EMAIL at
 * build time); every support link in the panel uses SUPPORT_URL.
 */
export const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "support@mxgi.io"
export const SUPPORT_URL = `mailto:${SUPPORT_EMAIL}`

export const WEBSITE_URL = "https://agentbox.mxgi.io"
/** The app with made-up data, in a task that waits for an approval. */
export const DEMO_URL = `${WEBSITE_URL}/app/demo/?thread=demo-site&paseo=on`

/** The legal pages live below this address, for example `<LEGAL_URL>/terms`. Unset: no links. */
export const LEGAL_URL = process.env.NEXT_PUBLIC_LEGAL_URL?.replace(/\/$/, "")

/** How long a build from a prepared image takes, for every place that promises it. */
export const BUILD_TIME = "about 2 minutes"
