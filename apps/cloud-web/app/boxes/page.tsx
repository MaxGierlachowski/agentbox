import type { Metadata } from "next"
import { BoxesView } from "./boxes-view"

export const metadata: Metadata = { title: "Your boxes" }

export default function BoxesPage() {
  return <BoxesView />
}
