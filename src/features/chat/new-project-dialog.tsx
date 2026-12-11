import { FolderIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

export type NewProjectRequest = {
  name: string
  directory: string | null
}

export function NewProjectDialog({
  open,
  onOpenChange,
  pickFolder,
  onCreate
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  pickFolder: () => Promise<string | null>
  onCreate: (request: NewProjectRequest) => void
}): React.ReactNode {
  const { t } = useTranslation()
  const [name, setName] = useState("")
  const [directory, setDirectory] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)

  useEffect(() => {
    if (!open) return
    setName("")
    setDirectory(null)
    setPicking(false)
  }, [open])

  const chooseFolder = async (): Promise<void> => {
    setPicking(true)
    try {
      const path = await pickFolder()
      if (path !== null) setDirectory(path)
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setPicking(false)
    }
  }

  const folderName = directory === null ? "" : (directory.split(/[\\/]/).filter(Boolean).at(-1) ?? "")
  // The folder is the one required field; its basename is the default project/session name.
  const effectiveName = name.trim() || folderName
  const canCreate = directory !== null && effectiveName !== "" && !picking
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[34rem]">
        <DialogHeader>
          <DialogTitle>{t("newProject.title")}</DialogTitle>
          <DialogDescription>{t("newProject.description")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-5">
          <label className="grid gap-1.5 text-xs font-medium text-foreground/80">
            <span>
              {t("newProject.name")}
              <span className="ms-1 font-normal text-muted-foreground">{t("newProject.optional")}</span>
            </span>
            <Input
              autoFocus
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              placeholder={t("newProject.namePlaceholder")}
              maxLength={60}
            />
          </label>
          <div className="grid gap-1.5 text-xs font-medium text-foreground/80">
            <span>
              {t("newProject.workingDirectory")}
              <span className="ms-0.5 text-destructive" aria-hidden="true">
                *
              </span>
            </span>
            <Button
              type="button"
              variant="outline"
              className="h-10 w-full justify-start gap-2 overflow-hidden font-normal"
              disabled={picking}
              onClick={() => void chooseFolder()}
            >
              <FolderIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate">{directory ?? t("newProject.chooseFolder")}</span>
            </Button>
            <p className="text-[11px] leading-5 font-normal text-muted-foreground">{t("newProject.folderHint")}</p>
            {!picking && directory === null && (
              <p className="text-[11px] leading-5 font-normal text-destructive/85">{t("newProject.folderRequired")}</p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t("actions.cancel")}
          </Button>
          <Button
            type="button"
            disabled={!canCreate}
            onClick={() => {
              if (!canCreate) return
              onCreate({ name: effectiveName, directory })
            }}
          >
            {t("newProject.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
