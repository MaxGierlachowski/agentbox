"use client"

import { type Text, t } from "@/lib/i18n"

/** A translated text inside a server component. */
export const T = ({ text }: { text: Text }) => t(text)
