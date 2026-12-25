import {
  TEMPLATE_ROLES,
  type TemplateRole,
  type TemplateText,
} from "@workspace/cloud-contract/ready-templates"

/* Zod-free entry of the cloud contract, like `./plans`. */
export {
  READY_TEMPLATES,
  TEMPLATE_ROLES,
  type TemplateRole,
  type TemplateText,
} from "@workspace/cloud-contract/ready-templates"

/** A box's "Save as a template" link: `#draft=<base64url JSON>`. Null without one or when broken. */
export function readDraft(hash: string): TemplateText | null {
  const encoded = hash.match(/^#draft=([\w-]+)$/)?.[1]
  if (!encoded) return null
  try {
    const bytes = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"))
    const json = new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)))
    const { roles, instructions, firstTask } = JSON.parse(json)
    return {
      name: "",
      description: "",
      roles: (roles as TemplateRole[])
        .filter((id) => Object.hasOwn(TEMPLATE_ROLES, id))
        .slice(0, 3),
      instructions: String(instructions).slice(0, 2000),
      firstTask: String(firstTask).slice(0, 500),
    }
  } catch {
    return null
  }
}
