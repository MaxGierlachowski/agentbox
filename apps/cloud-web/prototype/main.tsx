import { useEffect, useRef } from "react"
import { createRoot } from "react-dom/client"
import { Control } from "./control"
import { Building, Checkout, Configure, SignUp } from "./flow"
import { Notes } from "./kit"
import { Panel } from "./panel"
import css from "./saas.out.css" with { type: "text" }
import { store, useProto } from "./state"

const SCREENS = {
  signup: SignUp,
  configure: Configure,
  checkout: Checkout,
  building: Building,
  saas: Panel,
}

function Root() {
  const s = useProto()
  const Screen = SCREENS[s.stage as keyof typeof SCREENS]
  const box = useRef<HTMLDivElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page starts at its top
  useEffect(() => {
    box.current?.scrollTo(0, 0)
  }, [s.stage, s.page])
  useEffect(() => {
    document.getElementById("root")?.toggleAttribute("inert", !!Screen)
  }, [Screen])
  return (
    <div className="stage font-sans text-ink antialiased" key={s.run}>
      {Screen && (
        <div
          ref={box}
          data-screen={s.stage}
          className="proto-fade fixed inset-0 z-40 overflow-y-auto overflow-x-hidden bg-stage"
          key={s.stage}
        >
          <Screen />
        </div>
      )}
      <Notes />
      <Control />
    </div>
  )
}

// Its own shadow root: the dashboard's styles and the app's styles never meet.
const styles = css as unknown as string
const host = document.createElement("div")
host.id = "saas"
host.style.cssText = "position:relative;z-index:100000"
document.body.append(host)
const root = host.attachShadow({ mode: "open" })
// Registered properties only count in the document, not in a shadow root.
const props = styles.match(/@property [^{]+\{[^}]*\}/g)?.join("\n") ?? ""
document.head.append(Object.assign(document.createElement("style"), { textContent: props }))
const mount = document.createElement("div")
root.append(
  Object.assign(document.createElement("style"), {
    textContent: styles.replaceAll(":root", ":host"),
  }),
  mount,
)
createRoot(mount).render(<Root />)
void store
