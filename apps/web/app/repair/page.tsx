import { Gate } from "@/components/gate"
import { Repair } from "./repair"

export const metadata = { title: "Repair" }

export default function RepairPage() {
  return (
    <Gate>
      <Repair />
    </Gate>
  )
}
