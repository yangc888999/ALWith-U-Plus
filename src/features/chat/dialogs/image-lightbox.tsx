import type { ActivityImage } from "@alwith/module-chat/activity-host"
import { invoke } from "@tauri-apps/api/core"
import { writeImage } from "@tauri-apps/plugin-clipboard-manager"
import { openPath, revealItemsInDir } from "@tauri-apps/plugin-opener"
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  FolderOpenIcon,
  CopyIcon,
  LoaderCircleIcon,
  XIcon
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"
import { create } from "zustand"

import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu"
import { type AppInfo, openPathInApp, readAppsInfo } from "@/lib/open-with-app"
import { isMac } from "@/lib/platform"

import { chatFileName, downloadChatFile } from "../file-actions"

// Gallery entries keep their original attachment identity for file operations.
type PreviewImage = ActivityImage & { uri?: string }
type LightboxState = { images: PreviewImage[]; index: number; opening: number }
const useLightbox = create<LightboxState>(() => ({ images: [], index: 0, opening: 0 }))
const closeLightbox = (): void => useLightbox.setState({ images: [], index: 0 })

export function openImageLightbox(src: string, alt = "", uri?: string): void {
  openImageGallery([{ src, alt, uri }], 0)
}

export function openImageGallery(images: PreviewImage[], index: number): void {
  if (images[index] === undefined) throw new Error("Image gallery index is out of range")
  useLightbox.setState((state) => ({ images, index, opening: state.opening + 1 }))
}

function moveImage(direction: number): void {
  useLightbox.setState((state) => ({
    index: Math.max(0, Math.min(state.images.length - 1, state.index + direction))
  }))
}

function localPath(uri: string | undefined): string | null {
  if (!uri) return null
  if (uri.startsWith("file:")) {
    const url = new URL(uri)
    const path = decodeURIComponent(url.pathname)
    if (url.hostname && url.hostname !== "localhost") return `//${url.hostname}${path}`
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path
  }
  return uri.startsWith("/") || /^[A-Za-z]:[\\/]/.test(uri) || uri.startsWith("\\\\") ? uri : null
}

function ImagePreview({ image, index, count }: { image: PreviewImage; index: number; count: number }) {
  const { t } = useTranslation()
  const viewport = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  const [natural, setNatural] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState<"fit" | "width" | number>("fit")
  const [busy, setBusy] = useState(false)
  const [apps, setApps] = useState<AppInfo[]>([])
  const [appsError, setAppsError] = useState(false)
  const [failed, setFailed] = useState(false)
  const [materialized, setMaterialized] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  // Some tool-generated images carry the source file path only in `alt` (the title) and no
  // `uri`; without this the Open / Open in side panel buttons were disabled with no feedback.
  const path = localPath(image.uri) ?? localPath(image.alt) ?? materialized
  const data = /^data:(image\/[^;,]+);base64,([\s\S]*)$/.exec(image.src)
  const name = image.uri ? chatFileName(image.uri) : `image.${data?.[1]?.split("/")[1] ?? "png"}`
  const mime = data?.[1]?.toLowerCase() ?? null
  const extension = path?.split(/[?#]/, 1)[0]?.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? null
  // The Tauri image API can only decode formats enabled in the Rust image crate. Path-only images
  // have no MIME, so use their extension; unsupported formats never expose a broken copy action.
  const copyable = mime !== null ? /^image\/(png|jpe?g|webp)$/.test(mime) : /^(png|jpe?g|webp)$/.test(extension ?? "")
  const downloadable = data !== null
  const fit = zoom === "fit"
  const fitWidth = zoom === "width"
  const scale = typeof zoom === "number"
    ? zoom
    : natural.width > 0 && natural.height > 0 && bounds.width > 0 && bounds.height > 0
      ? Math.min(
          1,
          Math.max(1, bounds.width - 32) / natural.width,
          fitWidth ? 1 : Math.max(1, bounds.height - 32) / natural.height
        )
      : null
  useEffect(() => {
    if (menu === null) return
    const close = (): void => setMenu(null)
    window.addEventListener("pointerdown", close)
    window.addEventListener("blur", close)
    return () => {
      window.removeEventListener("pointerdown", close)
      window.removeEventListener("blur", close)
    }
  }, [menu])
  useEffect(() => {
    const node = viewport.current
    if (!node) return
    const measure = (): void => setBounds({ width: node.clientWidth, height: node.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await action()
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  const materialize = async (): Promise<string | null> => {
    if (path !== null) return path
    if (data === null) return null
    const saved = await invoke<string>("chat_write_image_attachment", { name, data: data[2] })
    setMaterialized(saved)
    return saved
  }
  const open = (): void => {
    void run(async () => {
      const target = await materialize()
      if (target === null) return
      await openPath(target)
    })
  }
  const copyImage = (): void => {
    if (!copyable) return
    setMenu(null)
    void run(async () => {
      // The clipboard plugin accepts a path or raw RGBA, not encoded PNG/JPEG bytes. A data URL
      // has to land on disk first; passing its base64 payload directly produced
      // "expected RGBA image data, found raw bytes" for generated images.
      const target = await materialize()
      if (target === null) return
      await writeImage(target)
      toast.success(t("chat.image.copied"))
    })
  }
  const loadApps = (): void => {
    setAppsError(false)
    void readAppsInfo(
      isMac()
        ? ["Preview", "Photos", "Adobe Photoshop", "Affinity Photo", "Pixelmator Pro", "GIMP"]
        : ["Photos", "Paint", "Adobe Photoshop", "GIMP"],
      true
    )
      .then(setApps)
      .catch(() => setAppsError(true))
  }
  return (
    <>
      <header className="flex w-full shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 flex-1 basis-32 items-center gap-2">
          <DialogClose
            render={
              <Button
                variant="default"
                size="icon-sm"
                className="shrink-0 rounded-full shadow-sm"
                title={t("workspace.closePreview")}
              />
            }
          >
            <XIcon />
            <span className="sr-only">{t("workspace.closePreview")}</span>
          </DialogClose>
          <DialogTitle className="min-w-0 truncate text-sm font-medium">{image.alt || name}</DialogTitle>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="toolbar" aria-label={t("chat.image.tools")}>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="outline" className="rounded-full" aria-label={t("chat.image.zoom")} />}
            >
              {fitWidth ? t("chat.image.fitWidth") : scale === null ? t("chat.image.fit") : `${Math.round(scale * 100)}%`}
              <ChevronDownIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuRadioGroup
                value={String(zoom)}
                onValueChange={(value) => {
                  if (viewport.current) {
                    viewport.current.scrollTop = 0
                    viewport.current.scrollLeft = 0
                  }
                  setZoom(value === "fit" || value === "width" ? value : Number(value))
                }}
              >
                <DropdownMenuRadioItem value="fit">{t("chat.image.fit")}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="width">{t("chat.image.fitWidth")}</DropdownMenuRadioItem>
                {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((value) => (
                  <DropdownMenuRadioItem key={value} value={String(value)}>
                    {value * 100}%
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="flex items-center rounded-full border bg-background">
            <Button
              variant="ghost"
              className="rounded-s-full"
              disabled={(!path && data === null) || busy}
              title={!path && data !== null ? t("chat.image.tempCopyHint") : undefined}
              onClick={open}
            >
              <FolderOpenIcon />
              {t("actions.open")}
            </Button>
            <DropdownMenu onOpenChange={(open) => open && loadApps()}>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    className="rounded-e-full"
                    disabled={(!path && data === null) || busy}
                    aria-label={t("chat.image.openWith")}
                  />
                }
              >
                <ChevronDownIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-48">
                {apps.map((app) => (
                  <DropdownMenuItem
                    key={app.bundle_id}
                    onClick={() => path && void run(() => openPathInApp(app.bundle_id, path))}
                  >
                    {app.icon && <img src={app.icon} alt="" className="size-4" />}
                    {app.name}
                  </DropdownMenuItem>
                ))}
                {appsError && <DropdownMenuItem disabled>{t("chat.image.appsUnavailable")}</DropdownMenuItem>}
                <DropdownMenuItem onClick={() => path && void run(() => revealItemsInDir(path))}>
                  {t("chat.filePreview.reveal")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {copyable && (
            <Button
              variant="outline"
              size="icon"
              className="rounded-full"
              disabled={busy}
              aria-label={t("chat.image.copy")}
              title={t("chat.image.copy")}
              onClick={copyImage}
            >
              <CopyIcon />
            </Button>
          )}
          {downloadable && (
            <Button
              variant="outline"
              size="icon"
              className="rounded-full"
              disabled={busy}
              aria-label={t("chat.content.download", { name })}
              title={t("chat.content.download", { name })}
              onClick={() => data && void run(() => downloadChatFile(image.uri ?? name, data[2]))}
            >
              {busy ? <LoaderCircleIcon className="motion-safe:animate-spin" /> : <DownloadIcon />}
            </Button>
          )}
        </div>
      </header>
      <div
        ref={viewport}
        data-image-mode={fit ? "fit" : fitWidth ? "width" : "zoom"}
        className={fit ? "min-h-0 w-full flex-1 overflow-hidden" : "min-h-0 w-full flex-1 overflow-auto"}
      >
        <div
          className={
            fit
              ? "flex h-full w-full items-center justify-center p-4"
              : fitWidth
                ? "grid min-h-full w-full place-items-center p-4"
                : "grid min-h-full w-max min-w-full place-items-center p-4"
          }
        >
          {failed ? (
            <p role="alert">{t("chat.image.unavailable")}</p>
          ) : (
            <img
              src={image.src}
              alt={image.alt}
              className={
                fit
                  ? "block max-h-full max-w-full object-contain shadow-sm"
                  : fitWidth
                    ? "block h-auto w-full max-w-full shadow-sm"
                    : "block max-w-none shadow-sm"
              }
              style={
                fitWidth
                  ? { maxWidth: natural.width || undefined }
                  : natural.width && scale !== null
                    ? { width: natural.width * scale, height: natural.height * scale }
                    : undefined
              }
              onLoad={(event) =>
                setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
              }
              onError={() => setFailed(true)}
              onContextMenu={(event) => {
                if (!copyable) return
                event.preventDefault()
                event.stopPropagation()
                setMenu({ x: event.clientX, y: event.clientY })
              }}
            />
          )}
        </div>
      </div>
      {count > 1 && (
        <>
          <Button
            variant="outline"
            size="icon"
            className="absolute start-3 top-1/2 rounded-full"
            aria-label={t("chat.image.previous")}
            disabled={index === 0}
            onClick={() => moveImage(-1)}
          >
            <ChevronLeftIcon />
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="absolute end-3 top-1/2 rounded-full"
            aria-label={t("chat.image.next")}
            disabled={index === count - 1}
            onClick={() => moveImage(1)}
          >
            <ChevronRightIcon />
          </Button>
        </>
      )}
      {menu !== null && copyable && (
        <div
          data-image-menu=""
          role="menu"
          className="fixed z-[80] min-w-36 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="flex h-8 w-full items-center gap-2 rounded px-2 text-left text-xs hover:bg-foreground/[0.06]"
            onClick={copyImage}
          >
            <CopyIcon className="size-3.5" />
            {t("chat.image.copy")}
          </button>
        </div>
      )}
    </>
  )
}

export function ImageLightbox() {
  const { t } = useTranslation()
  const { images, index, opening } = useLightbox()
  const image = images[index]
  return (
    <Dialog open={image !== undefined} onOpenChange={(open) => !open && closeLightbox()}>
      <DialogContent
        showCloseButton={false}
        aria-label={t("chat.image.view")}
        onKeyDown={(event) => {
          if (
            (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
            !event.defaultPrevented &&
            !(event.target instanceof Element && event.target.closest('[role="menu"], input, textarea, select'))
          ) {
            event.preventDefault()
            moveImage(event.key === "ArrowLeft" ? -1 : 1)
          }
        }}
        data-image-lightbox=""
        className="flex h-[min(calc(100dvh-2rem),64rem)] w-[min(calc(100vw-2rem),80rem)] max-w-none flex-col gap-0 overflow-hidden rounded-xl bg-popover/95 p-0 shadow-2xl backdrop-blur-md sm:max-w-none data-open:zoom-in-95 data-closed:zoom-out-95"
      >
        {image && (
          <ImagePreview
            key={`${opening}:${index}`}
            image={image}
            index={index}
            count={images.length}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
