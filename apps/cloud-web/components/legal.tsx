import { LEGAL_URL } from "@/lib/constants"
import { t, tx } from "@/lib/i18n"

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
      {tx(
        "By continuing you agree to the {terms} and the {use}. See the {privacy} and the {imprint}.",
        {
          terms: <LegalLink page="terms">{t("Terms")}</LegalLink>,
          use: <LegalLink page="acceptable-use">{t("Acceptable use policy")}</LegalLink>,
          privacy: <LegalLink page="privacy">{t("Privacy policy")}</LegalLink>,
          imprint: <LegalLink page="imprint">{t("Imprint")}</LegalLink>,
        },
      )}
    </p>
  )
}

export function LegalFooter() {
  if (!LEGAL_URL) return null
  return (
    <footer className="flex flex-wrap justify-center gap-x-5 gap-y-2 px-4 pb-8 text-[12.5px] text-ink-faint">
      <LegalLink page="terms">{t("Terms")}</LegalLink>
      <LegalLink page="acceptable-use">{t("Acceptable use")}</LegalLink>
      <LegalLink page="privacy">{t("Privacy")}</LegalLink>
      <LegalLink page="imprint">{t("Imprint")}</LegalLink>
    </footer>
  )
}
