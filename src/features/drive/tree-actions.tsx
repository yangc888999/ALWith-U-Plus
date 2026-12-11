import {
  type CondenseScope,
  driveFileDeepLink,
  driveFileWebUrl,
  resolveCondenseScope,
  resolveDriveRoot
} from "@alwith/module-drive/content"
import { isPinned, togglePinned, useDriveSelector } from "@alwith/module-drive/react"
import { invoke } from "@tauri-apps/api/core"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from "@/components/ui/context-menu"

import { drive } from "./controller"
import { driveFileSystem } from "./filesystem"
import { saveDrivePins, useDrivePins } from "./pinned"

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms)
    })
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

type LocalWebTarget = {
  syncState: string
  remoteFileId: string | null
  webBaseUrl: string
  webBaseUrlSource: "profile" | "fallback"
}

const PENDING_STATES = new Set(["pending", "uploading", "syncing"])
const FAILED_STATES = new Set(["error", "forbidden"])

function localWebLink(target: LocalWebTarget, id: string): string {
  return new URL(`/file/${encodeURIComponent(id)}`, target.webBaseUrl).toString()
}

/**
 * Resolve a file's cloud id, waiting for an in-flight upload.
 *
 * `fileRemoteId` alone is an instantaneous lookup: a just-saved local file has no id yet, and
 * asking Drive to sync it is what makes the link action work. This mirrors the shared
 * `cloudFileId` helper in module-drive 0.6.15 while staying on the 0.6.8 contract this fork
 * still uses.
 */
async function cloudFileId(
  path: string,
  label: (en: string, zh: string) => string
): Promise<string | number> {
  const immediate = await drive.request({ type: "fileRemoteId", path })
  if (immediate.type !== "id") throw new Error("Invalid Drive file identity response")
  if (immediate.data !== null) return immediate.data
  const file = await drive.request({ type: "file", path })
  const state = file.type === "file" && file.data !== null ? file.data : null
  if (state?.state === "ignored")
    throw new Error(label("This kind of file is not synchronized to the cloud, so it has no link", "这类文件不会同步到云端，所以没有云端链接"))
  if (state?.state === "skippedTooLarge")
    throw new Error(label("This file exceeds the upload limit and was not uploaded", "这个文件超过了上传大小上限，没有传到云端"))
  const failure = async (): Promise<string | null> => {
    try {
      const response = await drive.request({ type: "failedUploads" })
      if (response.type !== "failedUploads") return null
      return response.data.find((entry) => entry.path === (state?.path ?? path))?.message ?? null
    } catch {
      return null
    }
  }
  if (state?.state === "error" || state?.state === "forbidden") {
    const message = await failure()
    throw new Error(
      label(
        `This file failed to upload${message ? `: ${message}` : ""}`,
        `这个文件没传上去${message ? `：${message}` : "，看一下同步面板里的原因"}`
      )
    )
  }
  if (state?.projectId !== undefined && state?.projectId !== null)
    await drive.request({ type: "syncProject", projectId: state.projectId }).catch(() => undefined)
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    const current = await drive.request({ type: "fileRemoteId", path })
    if (current.type !== "id") throw new Error("Invalid Drive file identity response")
    if (current.data !== null) return current.data
  }
  const message = await failure()
  if (message)
    throw new Error(label(`This file failed to upload: ${message}`, `这个文件没传上去：${message}`))
  throw new Error(
    label(
      "This file is still uploading. Try again once it has finished",
      "这个文件还在上传，传完再试一次（文件大或网络慢时要多等一会儿）"
    )
  )
}

async function copyToClipboard(value: string, label: (en: string, zh: string) => string): Promise<void> {
  // The native clipboard is the reliable path in a WKWebView; the browser API is only a
  // fallback for environments where the plugin is unavailable.
  let nativeError: unknown = new Error(label("Could not copy the link", "复制链接失败"))
  try {
    await withTimeout(writeText(value), 2_000, label("Clipboard did not answer", "剪贴板没有响应"))
    return
  } catch (error) {
    nativeError = error
  }
  try {
    await withTimeout(
      navigator.clipboard.writeText(value),
      2_000,
      label("Clipboard did not answer", "剪贴板没有响应")
    )
  } catch {
    const area = document.createElement("textarea")
    area.value = value
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.opacity = "0"
    document.body.append(area)
    area.select()
    let copied = false
    try {
      copied = document.execCommand("copy")
    } catch {
      copied = false
    } finally {
      area.remove()
    }
    if (!copied) throw nativeError
  }
}

async function copyDriveLink(
  path: string,
  desktop: boolean,
  label: (en: string, zh: string) => string,
  fallbackWebBaseUrl?: string | null
): Promise<void> {
  const toastId = toast.loading(label("Copying link…", "正在复制链接…"))
  try {
    const local = await invoke<LocalWebTarget | null>("drive_local_web_target", { path })
    let value: string
    if (local !== null) {
      if (local.syncState !== "synced" || local.remoteFileId === null) {
        if (PENDING_STATES.has(local.syncState))
          throw new Error(label("This file is still syncing; copy the link when it finishes", "文件正在同步，完成后可复制网页链接"))
        if (FAILED_STATES.has(local.syncState))
          throw new Error(label("This file failed to sync, so there is no web link yet", "文件同步失败，尚无法生成网页链接"))
        throw new Error(label("This file has not been uploaded to Drive yet", "文件尚未上传至网盘"))
      }
      value = desktop
        ? driveFileDeepLink(local.remoteFileId).replace(/^alwith:/, "alwith-u:")
        : localWebLink(local, local.remoteFileId)
    } else {
      // Compatibility with a Drive index the native reader cannot map yet. Do not leave the
      // right-click action inert: resolve through the adapter and report its exact state.
      const id = await withTimeout(
        cloudFileId(path, label),
        8_000,
        label("This file is not in the local Drive index", "这个文件不在本地云盘索引中")
      )
      value = desktop
        ? driveFileDeepLink(id).replace(/^alwith:/, "alwith-u:")
        : (() => {
            if (!fallbackWebBaseUrl) throw new Error(label("Drive web address is unavailable", "网盘网页地址不可用"))
            return driveFileWebUrl(fallbackWebBaseUrl, id)
          })()
    }
    await copyToClipboard(value, label)
    toast.success(label("Link copied", "链接已复制"), { id: toastId })
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error), { id: toastId })
  }
}

/** Link-only actions stay available while the Drive service or its snapshot is temporarily down. */
export function DriveLinkActions({ path, isDirectory }: { path: string; isDirectory: boolean }): ReactNode {
  const { i18n } = useTranslation()
  if (isDirectory) return null
  const label = (en: string, zh: string): string => (i18n.language.startsWith("zh") ? zh : en)
  const realPath = path.replace(/\.yupcloud$/, "")
  const fallbackWebBaseUrl =
    typeof drive.getSnapshot === "function" ? drive.getSnapshot().snapshot?.webBaseUrl : undefined
  return (
    <>
      <ContextMenuItem onClick={() => void copyDriveLink(realPath, false, label, fallbackWebBaseUrl)}>
        {label("Copy web link", "复制网页链接")}
      </ContextMenuItem>
      <ContextMenuItem onClick={() => void copyDriveLink(realPath, true, label)}>
        {label("Copy desktop link", "复制桌面链接")}
      </ContextMenuItem>
    </>
  )
}

export function DriveTreeActions({
  path,
  isDirectory,
  onSharing,
  onCondense,
  onMove,
  onPublish,
  saveDocument
}: {
  path: string
  isDirectory: boolean
  onSharing: (path: string) => void
  onCondense: (scope: CondenseScope) => void
  onMove: (path: string, kind: "file" | "directory") => void
  onPublish: (path: string, kind: "file" | "directory") => void
  saveDocument: (path: string) => Promise<void>
}): ReactNode {
  const snapshot = useDriveSelector(
    drive,
    (state) => state.snapshot,
    (left, right) =>
      left?.roots === right?.roots &&
      left?.running === right?.running &&
      left?.baseUrl === right?.baseUrl &&
      left?.localRoot === right?.localRoot &&
      left?.webBaseUrl === right?.webBaseUrl
  )
  const { i18n } = useTranslation()
  const label = (en: string, zh: string): string => (i18n.language.startsWith("zh") ? zh : en)
  const profile = `${snapshot?.baseUrl ?? ""}|${snapshot?.localRoot ?? ""}`
  const pins = useDrivePins(profile)
  const match = resolveDriveRoot(path, snapshot?.roots ?? [])
  const scope = resolveCondenseScope(path, snapshot?.roots ?? [])
  if (!snapshot?.running || !match || !scope) return null
  const realPath = path.replace(/\.yupcloud$/, "")
  const run = (action: () => Promise<void>): void => {
    void action().catch((error) => toast.error(String(error)))
  }
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>{label("More cloud actions", "更多云盘操作")}</ContextMenuSubTrigger>
      <ContextMenuSubContent>
        <ContextMenuItem onClick={() => onSharing(realPath)}>
          {label("Sharing and permissions", "共享与权限")}
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onCondense(scope)}>
          {label("Condense into knowledge", "沉淀为知识")}
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() =>
            run(async () => {
              const stat = await (await driveFileSystem(path)).stat(path)
              if (!stat) throw new Error("The selected Drive entry no longer exists")
              saveDrivePins(
                profile,
                togglePinned(pins, {
                  path: realPath,
                  name: realPath.slice(realPath.lastIndexOf("/") + 1),
                  kind: stat.kind === "directory" ? "dir" : "file"
                })
              )
            })
          }
        >
          {label(isPinned(pins, realPath) ? "Unpin" : "Pin", isPinned(pins, realPath) ? "取消固定" : "固定")}
        </ContextMenuItem>
        {!isDirectory && !path.endsWith(".yupcloud") && match.root.canWrite && (
          <ContextMenuItem
            onClick={() =>
              run(async () => {
                await saveDocument(realPath)
                const response = await drive.request({ type: "saveVersion", path: realPath })
                if (response.type !== "id") throw new Error("Invalid Drive version response")
                if (response.data === null) throw new Error(label("This file is not in Drive", "此文件尚未进入云盘"))
                toast.success(label("Version saved", "版本已保存"))
              })
            }
          >
            {label("Save version now", "立即保存版本")}
          </ContextMenuItem>
        )}
        {match.root.canWrite && scope.scopePath !== null && (
          <ContextMenuItem
            onClick={() =>
              run(async () => {
                const stat = await (await driveFileSystem(path)).stat(path)
                if (!stat) throw new Error("The selected Drive entry no longer exists")
                onMove(path, stat.kind === "directory" ? "directory" : "file")
              })
            }
          >
            {label("Move to another project…", "移动到其他项目…")}
          </ContextMenuItem>
        )}
        {match.root.canWrite && scope.scopePath !== null && (
          <ContextMenuItem onClick={() => onPublish(path, isDirectory ? "directory" : "file")}>
            {label("Publish to…", "发布到…")}
          </ContextMenuItem>
        )}
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}
