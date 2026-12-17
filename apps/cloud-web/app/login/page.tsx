import type { Metadata } from "next"
import { AuthLayout } from "@/components/auth-layout"
import { LoginForm } from "./login-form"

export const metadata: Metadata = { title: "Sign in" }

export default function LoginPage() {
  return (
    <AuthLayout active={0}>
      <LoginForm />
    </AuthLayout>
  )
}
