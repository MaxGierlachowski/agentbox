import type { Metadata } from "next"
import { AuthLayout } from "@/components/auth-layout"
import { SignupForm } from "./signup-form"

export const metadata: Metadata = { title: "Create your account" }

export default function SignupPage() {
  return (
    <AuthLayout active={0}>
      <SignupForm />
    </AuthLayout>
  )
}
