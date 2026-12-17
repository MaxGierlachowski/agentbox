import Link from "next/link"
import { ContinueWithAccount } from "@/components/continue-with-account"

export function LoginForm() {
  return (
    <div className="flex flex-col gap-[18px]">
      <div>
        <h1 className="font-[680] text-4xl tracking-display">Welcome back</h1>
        <p className="mt-2.5 text-[15.5px] text-ink-muted leading-normal">
          Sign in with your Agentbox account: a passkey, your password or a code by email, whatever
          you set up.
        </p>
      </div>
      <ContinueWithAccount mode="signIn" label="Continue to sign in" />
      <p className="text-[13.5px] text-ink-muted">
        New to Agentbox?{" "}
        <Link href="/signup" className="text-brand-ink underline underline-offset-4">
          Create an account
        </Link>
      </p>
    </div>
  )
}
