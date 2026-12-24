import Link from "next/link"
import { ContinueWithAccount } from "@/components/continue-with-account"
import { SignupTerms } from "@/components/legal"

export function SignupForm() {
  return (
    <div className="flex flex-col gap-[18px]">
      <div>
        <h1 className="font-[680] text-4xl tracking-display">Create your account</h1>
        <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">
          Sign up with your email, then name your box.
        </p>
      </div>
      <ContinueWithAccount mode="signUp" label="Create account" />
      <SignupTerms />
      <p className="text-[13.5px] text-ink-muted">
        Already have an account?{" "}
        <Link href="/login" className="text-brand-ink underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </div>
  )
}
