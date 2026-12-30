import { Gate } from "@/components/gate"
import { Away } from "./away"

export const metadata = { title: "Sign in from anywhere" }

export default function AwayPage() {
  return (
    <Gate>
      <Away />
    </Gate>
  )
}
