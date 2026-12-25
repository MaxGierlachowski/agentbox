import {
  MAX_TEMPLATES,
  READY_TEMPLATES,
  type Template,
  type TemplateInput,
} from "@workspace/cloud-contract"
import { boxes, templates } from "@workspace/cloud-db"
import { and, asc, eq } from "drizzle-orm"
import { UserError } from "../boxes/service"
import type { Ctx } from "../ctx"
import { newId } from "../lib/crypto"

const own = (customerId: string, id: string) =>
  and(eq(templates.id, id), eq(templates.customerId, customerId))

const parse = (row: { id: string; content: string }): Template => ({
  ...(JSON.parse(row.content) as TemplateInput),
  id: row.id,
})

export async function listTemplates(ctx: Ctx, customerId: string): Promise<Template[]> {
  const rows = await ctx.db
    .select()
    .from(templates)
    .where(eq(templates.customerId, customerId))
    .orderBy(asc(templates.updatedAt))
  return rows.map(parse)
}

export async function saveTemplate(
  ctx: Ctx,
  customerId: string,
  { id, ...input }: TemplateInput & { id?: string },
): Promise<Template> {
  const values = { content: JSON.stringify(input), updatedAt: ctx.now() }
  if (id) {
    const [row] = await ctx.db
      .update(templates)
      .set(values)
      .where(own(customerId, id))
      .returning({ id: templates.id })
    if (!row) throw new UserError("NOT_FOUND", "This template does not exist anymore.")
    return { ...input, id }
  }
  const existing = await ctx.db.$count(templates, eq(templates.customerId, customerId))
  if (existing >= MAX_TEMPLATES)
    throw new UserError("PRECONDITION_FAILED", `You can have up to ${MAX_TEMPLATES} templates.`)
  const created = { ...input, id: newId("tpl") }
  await ctx.db.insert(templates).values({ ...values, id: created.id, customerId })
  return created
}

export async function deleteTemplate(ctx: Ctx, customerId: string, id: string) {
  await ctx.db.delete(templates).where(own(customerId, id))
}

/** A ready made template or one of the team. */
export async function findTemplate(ctx: Ctx, customerId: string, id: string): Promise<Template> {
  const ready = READY_TEMPLATES.find((t) => t.id === id)
  if (ready) return ready
  const row = await ctx.db.query.templates.findFirst({ where: own(customerId, id) })
  if (!row) throw new UserError("NOT_FOUND", "This template does not exist anymore.")
  return parse(row)
}

/** Part of deleting an account: templates and the copies in its boxes are personal data. */
export async function deleteTemplatesOf(ctx: Ctx, customerId: string) {
  await ctx.db.batch([
    ctx.db.delete(templates).where(eq(templates.customerId, customerId)),
    ctx.db.update(boxes).set({ template: null }).where(eq(boxes.customerId, customerId)),
  ])
}
