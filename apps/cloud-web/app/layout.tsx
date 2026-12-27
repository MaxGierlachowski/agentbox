import type { Metadata, Viewport } from "next"
import { FIRST_PAINT_SCRIPT } from "@/lib/banner"
import { GeistMono, GeistSans } from "./fonts"
import "./globals.css"
import { Providers } from "./providers"

export const metadata: Metadata = {
  title: { default: "Agentbox Cloud", template: "%s · Agentbox Cloud" },
  description: "Your private agentbox, ready in minutes.",
  robots: { index: false, follow: false },
}

export const viewport: Viewport = { themeColor: "#07070a", colorScheme: "dark" }

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`stage dark font-sans antialiased ${GeistSans.variable} ${GeistMono.variable}`}
      // data-banner, data-translate and lang are set before and after React hydrates.
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: FIRST_PAINT_SCRIPT }} />
      </head>
      <body className="min-h-dvh">
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
