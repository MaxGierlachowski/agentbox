/**
 * The emails of the sign in (Logto), in the look of our own. Prints the body for
 * `PUT /api/email-templates`: `bun logto/emails.ts > templates.json`, see docs/cloud-logto-setup.md.
 */
import { button, code, mailHtml } from "../src/lib/mail-layout"

const IGNORE = "If this wasn't you, you can ignore this email."
const CHANGE_PASSWORD = "If this wasn't you, change your password."

/** Type, subject, title, text and what to do if it was somebody else. */
const CODES = [
  [
    "Register",
    "Your Agentbox sign up code",
    "Welcome to Agentbox",
    "Enter this code to confirm your email and create your account.",
    IGNORE,
  ],
  [
    "SignIn",
    "Your Agentbox sign in code",
    "Sign in to Agentbox",
    "Enter this code to finish signing in.",
    IGNORE,
  ],
  [
    "ForgotPassword",
    "Reset your Agentbox password",
    "Reset your password",
    "Enter this code to choose a new password.",
    `${IGNORE} Your password stays the same.`,
  ],
  [
    "Generic",
    "Your Agentbox verification code",
    "Your verification code",
    "Enter this code to continue.",
    IGNORE,
  ],
  [
    "UserPermissionValidation",
    "Confirm it is you",
    "Confirm it is you",
    "Enter this code to go on with the change to your account.",
    CHANGE_PASSWORD,
  ],
  [
    "BindNewIdentifier",
    "Confirm your new email",
    "Confirm your new email",
    "Enter this code to add this email address to your Agentbox account.",
    IGNORE,
  ],
  [
    "MfaVerification",
    "Your Agentbox 2-step code",
    "Your 2-step code",
    "Enter this code to complete the second step of your sign in.",
    CHANGE_PASSWORD,
  ],
  [
    "BindMfa",
    "Set up 2-step verification",
    "Set up 2-step verification",
    "Enter this code to use this email address as your second step.",
    CHANGE_PASSWORD,
  ],
] as const

const template = (templateType: string, subject: string, content: string) => ({
  languageTag: "en",
  templateType,
  details: { subject, content, contentType: "text/html" },
})

export const templates = [
  ...CODES.map(([type, subject, title, text, other]) =>
    template(
      type,
      `${subject}: {{code}}`,
      mailHtml({
        title,
        paragraphs: [text],
        action: code("{{code}}"),
        note: `The code is valid for 10 minutes. ${other}`,
      }),
    ),
  ),
  template(
    "OrganizationInvitation",
    "You are invited to Agentbox",
    mailHtml({
      title: "You are invited",
      paragraphs: ["You have been invited to join a team on Agentbox."],
      action: button("{{link}}", "Accept invitation"),
      note: "If you did not expect this invitation, you can ignore this email.",
    }),
  ),
]

if (import.meta.main) console.log(JSON.stringify({ templates }, null, 1))
