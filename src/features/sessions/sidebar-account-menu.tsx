import { useSidebarOverlay } from "@alwith/module-chat/session-list"
import { GlobeIcon, LogOutIcon, SettingsIcon, UserPenIcon } from "lucide-react"
import { type ReactNode, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { ShortcutKey } from "@/components/alwith-ui/shortcut-hint"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { logoutPlatform } from "@/features/auth/store"
import { useDisplayProfile } from "@/features/profile/use-display-profile"
import { LANGUAGES } from "@/lib/i18n"
import { savePreference } from "@/lib/preferences"

export function SidebarAccountMenu({
  onOpenSettings,
  onEditProfile
}: {
  onOpenSettings: () => void
  onEditProfile?: () => void
}): ReactNode {
  const { t, i18n } = useTranslation()
  const profile = useDisplayProfile()
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  useSidebarOverlay(open)
  if (!profile) {
    // Signed out, the whole menu used to disappear — which took the only 设置 entry with it, so a
    // reader who chose 「暂不登录」 had no way to reach settings at all (2026-11-08). Keep a plain
    // button instead: the label is the page it opens.
    return (
      <Button
        variant="ghost"
        data-sidebar-settings-entry
        className="h-8 w-full justify-start gap-2 rounded-[10px] px-2 font-normal text-muted-foreground [-webkit-app-region:no-drag] [corner-shape:superellipse(1.5)] hover:bg-foreground/5"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={onOpenSettings}
      >
        <SettingsIcon className="size-4" />
        {t("sidebar.settings")}
      </Button>
    )
  }

  const displayName = profile.displayName
  const avatar = (
    <Avatar className="size-5 after:border-0">
      {profile.avatarUrl && <AvatarImage src={profile.avatarUrl} alt="" />}
      <AvatarFallback className="bg-primary text-xs text-primary-foreground">{profile.initials}</AvatarFallback>
    </Avatar>
  )

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            disabled={busy}
            aria-label={displayName}
            className="h-8 w-full justify-start gap-2 rounded-[10px] px-2 font-normal text-muted-foreground [corner-shape:superellipse(1.5)] hover:bg-foreground/5 data-popup-open:bg-foreground/5"
          />
        }
      >
        {avatar}
        <span className="min-w-0 truncate">{displayName}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-sidebar-popover=""
        side="top"
        align="start"
        sideOffset={8}
        className="w-[calc(var(--anchor-width)+36px)]"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center gap-2 px-2 py-2 text-sm font-medium text-popover-foreground">
            {avatar}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{displayName}</span>
              <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">{profile.email}</span>
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
        </DropdownMenuGroup>
        <DropdownMenuGroup>
          <DropdownMenuItem className="h-8 py-0" onClick={onEditProfile ?? onOpenSettings}>
            <UserPenIcon className="text-muted-foreground" />
            {t("settings.profileEdit")}
          </DropdownMenuItem>
          <DropdownMenuItem className="h-8 py-0" onClick={onOpenSettings}>
            <SettingsIcon className="text-muted-foreground" />
            {t("sidebar.settings")}
            <ShortcutKey shortcut="CmdOrCtrl+," className="ml-auto shrink-0" />
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="h-8 py-0">
              <GlobeIcon className="text-muted-foreground" />
              {t("settings.language")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent data-sidebar-popover="">
              <DropdownMenuRadioGroup
                value={i18n.language}
                onValueChange={(value) => {
                  const language = value as string
                  void (async () => {
                    await i18n.changeLanguage(language)
                    await savePreference("language", language)
                  })().catch((error: unknown) => toast.error(error instanceof Error ? error.message : String(error)))
                }}
              >
                {LANGUAGES.map((language) => (
                  <DropdownMenuRadioItem key={language.code} value={language.code}>
                    {language.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            disabled={busy}
            className="h-8 py-0"
            onClick={() => {
              setBusy(true)
              void logoutPlatform()
                .catch(() => toast.error(t("platformAuth.failed")))
                .finally(() => setBusy(false))
            }}
          >
            <LogOutIcon className="text-muted-foreground" />
            {t("sidebar.signOut")}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
