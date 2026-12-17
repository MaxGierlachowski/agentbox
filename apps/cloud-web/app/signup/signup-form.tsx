import { Check } from "lucide-react"
import Link from "next/link"
import { ContinueWithAccount } from "@/components/continue-with-account"

const BENEFITS = [
  "One account for the panel and your boxes",
  "Sign in with a passkey, add two-factor whenever you like",
  "Your box comes pre claimed in your name, no setup code to copy",
]

export function SignupForm() {
  return (
    <div className="flex flex-col gap-[18px]">
      <div>
        <p className="font-mono text-[12px] text-ink-faint uppercase tracking-[.08em]">
          Step 1 of 3
        </p>
        <h1 className="mt-2 font-[680] text-4xl tracking-display">Create your account</h1>
        <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">
          Sign up with your email on the Agentbox account page, then come straight back here to
          configure your box.
        </p>
      </div>
      <ul className="flex flex-col gap-2.5 text-[14px] text-ink-muted">
        {BENEFITS.map((b) => (
          <li key={b} className="flex items-start gap-2.5">
            <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-brand-ink" />
            {b}
          </li>
        ))}
      </ul>
      <ContinueWithAccount mode="signUp" label="Create account" />
      <p className="text-[12.5px] text-ink-faint leading-normal">
        By continuing you agree to the Terms and the Acceptable use policy.
      </p>
      <p className="text-[13.5px] text-ink-muted">
        Already have an account?{" "}
        <Link href="/login" className="text-brand-ink underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </div>
  )
}
