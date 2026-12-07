import { Suspense } from "react"
import { FullPageSpinner } from "../../components/full-page-spinner"
import { SignInForm } from "./sign-in-form"

export const metadata = { title: "Sign in" }

export default function SignInPage() {
  return (
    <Suspense fallback={<FullPageSpinner />}>
      <SignInForm />
    </Suspense>
  )
}
