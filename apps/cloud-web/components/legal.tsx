import { LEGAL_URL } from "@/lib/constants"

function LegalLink({ page, children }: { page: string; children: string }) {
  return (
    <a
      href={`${LEGAL_URL}/${page}`}
      className="rounded underline underline-offset-4 hover:text-ink"
    >
      {children}
    </a>
  )
}

export function SignupTerms() {
  if (!LEGAL_URL) return null
  return (
    <p className="text-[12.5px] text-ink-faint leading-normal">
      By continuing you agree to the <LegalLink page="terms">Terms</LegalLink> and the{" "}
      <LegalLink page="acceptable-use">Acceptable use policy</LegalLink>. See the{" "}
      <LegalLink page="privacy">Privacy policy</LegalLink> and the{" "}
      <LegalLink page="imprint">Imprint</LegalLink>.
    </p>
  )
}

export function LegalFooter() {
  if (!LEGAL_URL) return null
  return (
    <footer className="flex flex-wrap justify-center gap-x-5 gap-y-2 px-4 pb-8 text-[12.5px] text-ink-faint">
      <LegalLink page="terms">Terms</LegalLink>
      <LegalLink page="acceptable-use">Acceptable use</LegalLink>
      <LegalLink page="privacy">Privacy</LegalLink>
      <LegalLink page="imprint">Imprint</LegalLink>
    </footer>
  )
}
