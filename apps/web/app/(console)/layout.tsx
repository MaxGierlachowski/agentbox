import { Kbd } from "@workspace/ui/components/kbd"
import { Separator } from "@workspace/ui/components/separator"
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@workspace/ui/components/sidebar"
import type { ReactNode } from "react"
import { AppSidebar } from "@/components/app-sidebar"
import { CommandMenu } from "@/components/command-menu"
import { Gate } from "@/components/gate"

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <Gate>
      <SidebarProvider>
        <AppSidebar />
        {/* Without min-w-0 a wide table makes the whole page wider than an upright iPad. */}
        <SidebarInset className="min-w-0">
          <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/85 px-4 backdrop-blur">
            <SidebarTrigger className="-ml-1" />
            <Separator
              orientation="vertical"
              className="mr-2 data-vertical:h-4 data-vertical:self-center"
            />
            <span className="text-muted-foreground text-sm">Console</span>
            <span className="ml-auto hidden pointer-coarse:hidden text-muted-foreground text-xs sm:inline">
              Jump to <Kbd>⌘</Kbd> <Kbd>K</Kbd>
            </span>
          </header>
          <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 p-4 md:p-6">
            {children}
          </div>
        </SidebarInset>
        <CommandMenu />
      </SidebarProvider>
    </Gate>
  )
}
