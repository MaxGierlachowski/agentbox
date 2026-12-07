// Outgoing mail. SES in AWS (the task role may send as MAIL_FROM), the log in development, a list
// in tests.
import type { Log } from "../log"

export interface Mail {
  to: string
  subject: string
  text: string
}

export interface Mailer {
  send(mail: Mail): Promise<void>
}

/** Development: the mail goes to stdout, so the sign-in link can be clicked from the terminal. */
export function consoleMailer(log: Log): Mailer {
  return {
    async send(mail) {
      log.info("mail.console", { to: mail.to, subject: mail.subject })
      process.stdout.write(`\n--- mail to ${mail.to}: ${mail.subject}\n${mail.text}\n---\n\n`)
    },
  }
}

/** Tests: keeps what was sent. */
export function memoryMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = []
  return { sent, send: async (mail) => void sent.push(mail) }
}

/** SES v2 with the credentials and region of the ECS task (AWS_REGION is set by Fargate). */
export function sesMailer(from: string): Mailer {
  let client: Promise<{ send: (mail: Mail) => Promise<unknown> }> | undefined
  const connect = async () => {
    const { SESv2Client, SendEmailCommand } = await import("@aws-sdk/client-sesv2")
    const ses = new SESv2Client({})
    return {
      send: (mail: Mail) =>
        ses.send(
          new SendEmailCommand({
            FromEmailAddress: from,
            Destination: { ToAddresses: [mail.to] },
            Content: {
              Simple: {
                Subject: { Data: mail.subject, Charset: "UTF-8" },
                Body: { Text: { Data: mail.text, Charset: "UTF-8" } },
              },
            },
          }),
        ),
    }
  }
  return {
    async send(mail) {
      client ??= connect()
      await (await client).send(mail)
    },
  }
}
