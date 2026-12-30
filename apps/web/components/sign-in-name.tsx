"use client"

import { SignInName } from "@workspace/contract"
import { Input } from "@workspace/ui/components/input"
import { type ComponentProps, useState } from "react"
import { t } from "@/lib/i18n"

export const validSignInName = (value: string) => SignInName.safeParse(value.trim()).success

type InputProps = Omit<ComponentProps<typeof Input>, "type" | "value"> & { value: string }

/** Mail address or username. Phones must not write it with a capital or correct it. */
export function SignInNameInput(props: InputProps) {
  return (
    <Input
      name="username"
      autoComplete="username"
      inputMode="email"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      required
      {...props}
    />
  )
}

/** For choosing one: says what it is good for, or what is wrong with it once the field is left. */
export function NewSignInName({ id, onBlur, ...props }: InputProps & { id: string }) {
  const [left, setLeft] = useState(false)
  const wrong = left && props.value.trim() !== "" && !validSignInName(props.value)
  return (
    <>
      <SignInNameInput
        id={id}
        aria-describedby={`${id}-help`}
        aria-invalid={wrong}
        onBlur={(e) => {
          setLeft(true)
          onBlur?.(e)
        }}
        {...props}
      />
      <p
        id={`${id}-help`}
        aria-live="polite"
        className={wrong ? "text-destructive text-xs" : "text-muted-foreground text-xs"}
      >
        {wrong
          ? t("Enter a mail address, or a username of 2 or more letters and digits without spaces.")
          : t("You sign in with it. Agentbox sends nothing to it.")}
      </p>
    </>
  )
}
