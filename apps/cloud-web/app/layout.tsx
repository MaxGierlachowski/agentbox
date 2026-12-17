import type { Metadata, Viewport } from "next"
import { GeistMono, GeistSans } from "./fonts"
import "./globals.css"
import { Providers } from "./providers"

export const metadata: Metadata = {
  title: { default: "Agentbox Cloud", template: "%s · Agentbox Cloud" },
  description: "Your private agent box, ready in minutes.",
  robots: { index: false, follow: false },
}

export const viewport: Viewport = { themeColor: "#07070a", colorScheme: "dark" }

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`stage dark font-sans antialiased ${GeistSans.variable} ${GeistMono.variable}`}
    >
      <body className="min-h-dvh">
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
