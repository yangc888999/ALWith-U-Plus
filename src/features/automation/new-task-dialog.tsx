// 「新建定时任务」弹窗：名称 + 大号提示词 + 工作空间/完全访问两个下拉 +
// 重复/时间/有效期一行 + 取消/确定。自定义工作空间用原生目录选择器，不让人手敲绝对路径。
// 编辑时复用同一个弹窗，字段从既有任务回填。

import { isTauri } from "@tauri-apps/api/core"
import { open as openDialog } from "@tauri-apps/plugin-dialog"
import { CheckIcon, CircleAlertIcon, FileTextIcon, FolderOpenIcon, LockIcon, ShieldCheckIcon } from "lucide-react"
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "sonner"

import { commands } from "@/bindings"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "@/components/ui/alert-dialog"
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
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { defaultModelChoice } from "@/lib/default-model"
import { describeError } from "@/lib/error-text"
import type { ModelOption } from "@/lib/model-options"
import { openExternal } from "@/lib/open"
import { useModelOptions } from "@/lib/use-model-options"
import { cn } from "@/lib/utils"

import { LarkTargetPicker } from "./lark-target-picker"
import { LarkUserPermissionDialog } from "./lark-user-permission-dialog"
import {
  isRepeatRule,
  type LarkTarget,
  REPEAT_RULES,
  type RepeatRule,
  type ScheduledTask,
  type TaskDraft
} from "./types"

/** 新建一个任务时的默认字段（时间 08:05 对应参考图的卡片示例）。 */
export const DEFAULT_TASK_DRAFT: TaskDraft = {
  name: "",
  prompt: "",
  promptFile: "",
  instruction: "",
  cwd: "",
  fullAccess: true,
  model: "",
  effort: "",
  fastMode: false,
  larkNotify: false,
  larkScriptSend: false,
  larkValidate: true,
  larkScriptPath: "",
  larkTargets: [],
  larkMessageFormat: "markdown",
  larkIdentity: "bot",
  larkDeliveryMode: "artifact",
  larkRequireImages: true,
  larkRequiredSections: "",
  larkAlertOnFailure: true,
  repeat: "daily",
  intervalMinutes: 60,
  time: "08:05",
  validUntil: null,
  enabled: true
}

/** 原生 select：和 Input 同一套高度 / 边框，让每个控件在深色底上都能被认出来。 */
const selectClass =
  "h-9 w-full min-w-0 cursor-pointer rounded-md border border-input bg-background px-2.5 text-sm text-foreground shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30"

/** 一个字段 = 标签 + 控件 + 可选说明。标签在上方，窄屏时三者仍然对齐。 */
function ControlField({
  label,
  htmlFor,
  hint,
  className,
  children
}: {
  label: string
  htmlFor: string
  hint?: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-xs font-medium text-foreground/80">
        {label}
      </label>
      {children}
      {hint !== undefined && <p className="text-[11px] leading-4 text-muted-foreground">{hint}</p>}
    </div>
  )
}

/** 一组字段的标题：把弹窗读成「任务 → 调度 → 执行 → 推送」四段，而不是一长串控件。 */
function FormSection({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="space-y-0.5">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        {description !== undefined && <p className="text-xs leading-5 text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  )
}

function draftFromTask(task: ScheduledTask | null): TaskDraft {
  if (task === null) return { ...DEFAULT_TASK_DRAFT }
  return {
    name: task.name,
    prompt: task.prompt,
    promptFile: task.promptFile,
    instruction: task.instruction ?? "",
    cwd: task.cwd,
    fullAccess: task.fullAccess,
    model: task.model,
    effort: task.effort,
    fastMode: task.fastMode,
    larkNotify: task.larkNotify,
    larkScriptSend: task.larkScriptSend === true,
    larkValidate: task.larkValidate !== false,
    larkScriptPath: task.larkScriptPath ?? "",
    larkTargets: task.larkTargets,
    larkMessageFormat: task.larkMessageFormat ?? "markdown",
    larkIdentity: task.larkIdentity,
    larkDeliveryMode: task.larkDeliveryMode ?? "summary",
    larkRequireImages: task.larkRequireImages ?? false,
    larkRequiredSections: task.larkRequiredSections ?? "",
    larkAlertOnFailure: task.larkAlertOnFailure ?? true,
    repeat: task.repeat,
    intervalMinutes: task.intervalMinutes,
    time: task.time,
    validUntil: task.validUntil,
    enabled: task.enabled
  }
}

function normalizedPath(value: string): string {
  return value.replaceAll("\\", "/").replace(/\/+$/, "")
}

function isInsideDirectory(file: string, directory: string): boolean {
  const normalizedFile = normalizedPath(file)
  const normalizedDirectory = normalizedPath(directory)
  if (normalizedFile === "" || normalizedDirectory === "") return false
  const caseFold = /^[A-Za-z]:\//.test(normalizedDirectory)
    ? (value: string) => value.toLowerCase()
    : (value: string) => value
  return caseFold(normalizedFile).startsWith(`${caseFold(normalizedDirectory)}/`)
}

function relativePromptPath(file: string, directory: string): string {
  if (!isInsideDirectory(file, directory)) return file
  return normalizedPath(file).slice(normalizedPath(directory).length + 1)
}

export function NewTaskDialog({
  open,
  onOpenChange,
  task,
  executed = false,
  onSubmit,
  onOpenExtensions
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** null = 新建；否则为编辑。 */
  task: ScheduledTask | null
  /** A task that has a run record: its project folder is immutable. */
  executed?: boolean
  onSubmit: (draft: TaskDraft) => void
  onOpenExtensions?: () => void
}) {
  const { t } = useTranslation()
  // 与 ① ② ③ ④ 同一个出口：候选集、分组名、显示名（已清洗星号别名 / 「可能不可用」）、
  // Effort 档位、可用性与 GPT 家族判定全部由 `useModelOptions()` 提供。定时任务无人值守，
  // 更不能在这里自建第二份清单去猜哪些 id 能跑。
  const modelOptions = useModelOptions()
  const [form, setForm] = useState<TaskDraft>(() => draftFromTask(task))
  const [userPermissionOpen, setUserPermissionOpen] = useState(false)
  const [validityMode, setValidityMode] = useState<"forever" | "until">(() => (task?.validUntil ? "until" : "forever"))
  const [promptPreview, setPromptPreview] = useState("")
  const [promptPreviewError, setPromptPreviewError] = useState<string | null>(null)
  const [promptPreviewLoading, setPromptPreviewLoading] = useState(false)
  const [promptSaveState, setPromptSaveState] = useState<"idle" | "dirty" | "saving" | "saved" | "error">("idle")
  const [promptSaveError, setPromptSaveError] = useState<string | null>(null)
  const savedPrompt = useRef("")
  const promptPreviewRef = useRef("")
  const promptSaveChain = useRef<Promise<void>>(Promise.resolve())
  const promptSaveSequence = useRef(0)
  promptPreviewRef.current = promptPreview
  const [reminder, setReminder] = useState<"workspace" | "prompt" | "unreadable" | null>(null)
  // 高级设置是常驻分组：折叠把「推送到飞书」这个本轮主角藏起来，编辑历史任务时尤其难找。
  // selfTarget = 飞书 CLI 登录态里的本人，新建/开启推送时作为默认收件人列出来。
  // authChecked 只用来决定「读不到本人」这句提示何时出现，不做 spinner：这个请求通常瞬时返回，
  // 放个转圈反而让常驻分组看起来一直在加载。
  const [selfTarget, setSelfTarget] = useState<LarkTarget | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  // 飞书 CLI 组件本身装没装：没装的话推送这条路根本走不通，要给出「去安装」的入口，
  // 而不是让人对着一个永远发不出去的开关发愣（2026-11-08）。
  const [cliAvailable, setCliAvailable] = useState<boolean | null>(null)
  const autoFilledSelf = useRef(false)
  const defaultNotifyApplied = useRef(false)
  const defaultChoice = useMemo(() => (open ? defaultModelChoice() : null), [open])

  // 每次打开（或切换编辑对象）都用当前任务回填，避免残留上一次的草稿。
  useEffect(() => {
    if (!open) return
    setForm(draftFromTask(task))
    setValidityMode(task?.validUntil ? "until" : "forever")
    setAuthChecked(false)
    setCliAvailable(null)
    setPromptPreview("")
    setPromptPreviewError(null)
    setPromptPreviewLoading(false)
    setPromptSaveState("idle")
    setPromptSaveError(null)
    savedPrompt.current = ""
    setReminder(null)
    autoFilledSelf.current = false
    defaultNotifyApplied.current = false
  }, [open, task])

  // Preview the selected Markdown file. The task stores the path, not a copy, so opening the
  // dialog always shows the file's current contents.
  useEffect(() => {
    if (!open) return
    const path = form.promptFile.trim()
    if (path === "") {
      setPromptPreviewError(null)
      setPromptPreviewLoading(false)
      setPromptSaveState("idle")
      setPromptSaveError(null)
      savedPrompt.current = task?.prompt ?? ""
      setPromptPreview(task?.prompt ?? "")
      return
    }
    if (!isTauri()) return
    let cancelled = false
    setPromptPreviewLoading(true)
    setPromptPreviewError(null)
    void commands
      .readTextFile({ path })
      .then((text) => {
        if (!cancelled) {
          savedPrompt.current = text
          setPromptPreview(text)
          setPromptSaveState("idle")
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setPromptPreview("")
        setPromptPreviewError(describeError(error))
      })
      .finally(() => {
        if (!cancelled) setPromptPreviewLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, form.promptFile, task?.prompt])

  const persistPrompt = useCallback(
    async (cwd: string, path: string, content: string): Promise<boolean> => {
      if (!isTauri() || path === "") return true
      if (content.trim() === "") {
        setPromptSaveState("error")
        setPromptSaveError(t("automation.promptFileEmpty"))
        return false
      }
      const sequence = ++promptSaveSequence.current
      setPromptSaveState("saving")
      setPromptSaveError(null)
      const write = promptSaveChain.current.then(() => commands.automationPromptWrite({ cwd, path, content }))
      promptSaveChain.current = write.then(
        () => undefined,
        () => undefined
      )
      try {
        await write
        if (sequence === promptSaveSequence.current) {
          savedPrompt.current = content
          setPromptSaveState(promptPreviewRef.current === content ? "saved" : "dirty")
        }
        return true
      } catch (cause) {
        if (sequence === promptSaveSequence.current) {
          setPromptSaveState("error")
          setPromptSaveError(t("automation.promptFileSaveFailed", { message: describeError(cause) }))
        }
        return false
      }
    },
    [t]
  )

  // Editing the preview writes through to the Markdown file. The task keeps a path, so this is the
  // same file every run will read; a short debounce avoids one disk write per keystroke.
  useEffect(() => {
    if (!open || promptPreviewLoading) return
    const path = form.promptFile.trim()
    if (path === "" || promptPreview === savedPrompt.current) return
    setPromptSaveState("dirty")
    const timer = window.setTimeout(() => {
      void persistPrompt(form.cwd.trim(), path, promptPreview)
    }, 600)
    return () => window.clearTimeout(timer)
  }, [open, form.cwd, form.promptFile, promptPreview, promptPreviewLoading, persistPrompt])

  const flushPromptSave = useCallback(async (): Promise<boolean> => {
    const path = form.promptFile.trim()
    if (path === "" || promptPreview === savedPrompt.current) return true
    return persistPrompt(form.cwd.trim(), path, promptPreview)
  }, [form.cwd, form.promptFile, persistPrompt, promptPreview])

  // 授权人本人（飞书 CLI 登录态里的 user identity）。
  useEffect(() => {
    if (!open || !isTauri()) return
    let cancelled = false
    void commands
      .larkCliStatus()
      .then((status) => {
        if (!cancelled) setCliAvailable(status.available)
      })
      .catch(() => {
        if (!cancelled) setCliAvailable(false)
      })
    void commands
      .larkCliAuthStatus()
      .then((status) => {
        if (cancelled) return
        const user = status.identities.find(
          (identity) =>
            identity.kind === "user" &&
            identity.available &&
            typeof identity.openId === "string" &&
            identity.openId !== ""
        )
        if (user?.openId) {
          setSelfTarget({
            id: user.openId,
            name: user.userName ?? t("automation.larkSelfFallback"),
            kind: "user"
          })
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setAuthChecked(true)
      })
    return () => {
      cancelled = true
    }
  }, [open, t])

  // 打开「推送结果到飞书」且没有收件人时，默认发给授权人本人；只补一次，之后用户可自由删改。
  useEffect(() => {
    if (!open || !form.larkNotify || selfTarget === null || autoFilledSelf.current) return
    if (form.larkTargets.length > 0) {
      autoFilledSelf.current = true
      return
    }
    autoFilledSelf.current = true
    setForm((previous) => (previous.larkTargets.length > 0 ? previous : { ...previous, larkTargets: [selfTarget] }))
  }, [open, form.larkNotify, form.larkTargets.length, selfTarget])

  // 「推送结果到飞书」对**新建任务**默认打开，收件人就是授权人本人（2026-11-08 用户要求：
  // 每次新建都要手动开一遍太啰嗦）。只在真的读到本人账号时才默认开：读不到（没装 CLI / 没登录）
  // 还默认开，等于给每个任务埋一个必然发不出去的动作，那种情况交给下面的安装 / 登录引导。
  useEffect(() => {
    if (!open || task !== null || defaultNotifyApplied.current) return
    if (selfTarget !== null) {
      defaultNotifyApplied.current = true
      setForm((previous) => (previous.larkNotify ? previous : { ...previous, larkNotify: true }))
      return
    }
    // 检查完了还是没有本人：就此定案，别等用户手动关掉之后再被异步结果翻回开启。
    if (authChecked) defaultNotifyApplied.current = true
  }, [open, task, selfTarget, authChecked])

  const patch = (next: Partial<TaskDraft>): void => setForm((previous) => ({ ...previous, ...next }))
  // 分组也直接取统一出口的 `groups`，不再按 groupId 自建一份：分组名、顺序、图标口径
  // 与设置页 / 聊天框 / 拉会成员完全一致。
  const options: readonly ModelOption[] = open ? modelOptions.options : []
  const modelGroups = open ? modelOptions.groups : []
  // An edited task may name a model the engine has since withdrawn. Keep it visible instead of
  // rendering a blank select that looks like "follow default" while actually saving the old id.
  const modelMissing = form.model !== "" && !options.some((entry) => entry.id === form.model)
  // 选中的模型条目决定 Effort 档位与「加速」是否可用：档位来自统一出口，不在这里另造。
  const selectedEntry = options.find((entry) => entry.id === form.model)
  const effortOptions = selectedEntry?.efforts ?? []
  // 「加速」（fast mode）只有 GPT 家族认；用出口的 `isNative` 判定，与四处口径一致。
  const canFast = selectedEntry?.isNative === true
  // 只读摘要：任务没指定模型/档位时，把「设置 → 默认模型」里真正会生效的值显示出来，
  // 而不是让「跟随默认」变成一句看不出内容的空话。
  const defaultEntry = options.find((entry) => entry.id === (defaultChoice?.model ?? ""))
  const pinned = form.model !== ""
  const summaryModel = pinned
    ? (selectedEntry?.label ?? form.model)
    : (defaultEntry?.label ?? defaultChoice?.model ?? t("automation.modelBuiltinDefault"))
  const summaryEffort = pinned
    ? form.effort !== ""
      ? form.effort
      : (selectedEntry?.defaultEffort ?? t("automation.effortDefaultShort"))
    : (defaultChoice?.effort ?? defaultEntry?.defaultEffort ?? t("automation.effortDefaultShort"))
  // 选中模型后，Effort / 加速仍按所选模型来；留空时才显示全局默认。
  const effortDisabled = !pinned || effortOptions.length === 0
  // Keep the submit button clickable when the folder or prompt file is missing: pressing it opens
  // the required-field reminder instead of leaving the reader with a dead disabled button.
  const canSubmit =
    form.name.trim() !== "" && (!form.larkNotify || form.larkScriptSend === true || form.larkTargets.length > 0)
  const workspaceLocked = (executed || task?.folderLocked === true) && form.cwd.trim() !== ""
  const promptFileName = relativePromptPath(form.promptFile, form.cwd)
  const promptEditorHint =
    promptSaveError ??
    promptPreviewError ??
    (promptSaveState === "saving"
      ? t("automation.promptFileSaving")
      : promptSaveState === "dirty"
        ? t("automation.promptFileDirty")
        : promptSaveState === "saved"
          ? t("automation.promptFileSavedHint")
          : t("automation.promptFileEditableHint"))
  const reminderTitle =
    reminder === "workspace"
      ? t("automation.workspaceRequiredTitle")
      : reminder === "prompt"
        ? t("automation.promptFileRequiredTitle")
        : t("automation.promptFileUnreadableTitle")
  const reminderDescription =
    reminder === "workspace"
      ? t("automation.workspaceRequiredDesc")
      : reminder === "prompt"
        ? t("automation.promptFileRequiredDesc")
        : t("automation.promptFileUnreadableDesc")

  /** Script mode only needs the path for display and editing; execution still follows the prompt. */
  const pickScript = async (): Promise<void> => {
    if (!isTauri()) return
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        defaultPath: (form.larkScriptPath ?? "").trim() || form.cwd.trim() || undefined
      })
      if (typeof picked === "string" && picked !== "") patch({ larkScriptPath: picked })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }
  const openScript = (): void => {
    const path = (form.larkScriptPath ?? "").trim()
    if (path === "") return
    void openExternal(path).catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error))
    )
  }
  const focusPrompt = (): void => {
    const editor = document.getElementById("automation-prompt-file")
    editor?.scrollIntoView({ block: "center", behavior: "smooth" })
    window.setTimeout(() => editor?.focus(), 250)
  }

  /** Pick the working directory through the OS dialog: hand-typed absolute paths are easy to get
   *  wrong and cannot be validated without touching the filesystem. */
  const pickWorkspace = async (): Promise<void> => {
    if (!isTauri() || workspaceLocked) return
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        defaultPath: form.cwd.trim() || undefined
      })
      if (typeof picked === "string" && picked !== "") {
        // A prompt file from the old folder cannot silently stay selected under the new one.
        patch({ cwd: picked, promptFile: "", prompt: "" })
        setPromptPreview("")
        setPromptPreviewError(null)
        setPromptSaveState("idle")
        setPromptSaveError(null)
        savedPrompt.current = ""
      }
    } catch (cause) {
      toast.error(describeError(cause))
    }
  }

  const pickPromptFile = async (): Promise<void> => {
    if (!isTauri()) return
    if (form.cwd.trim() === "") {
      setReminder("workspace")
      return
    }
    try {
      const picked = await openDialog({
        directory: false,
        multiple: false,
        defaultPath: form.cwd.trim(),
        filters: [{ name: "Markdown", extensions: ["md", "markdown"] }]
      })
      if (typeof picked !== "string" || picked === "") return
      if (!isInsideDirectory(picked, form.cwd.trim())) {
        toast.error(t("automation.promptFileOutsideWorkspace"))
        return
      }
      const text = await commands.readTextFile({ path: picked })
      patch({ promptFile: picked, prompt: "" })
      savedPrompt.current = text
      setPromptPreview(text)
      setPromptPreviewError(null)
      setPromptSaveState("idle")
      setPromptSaveError(null)
    } catch (cause) {
      toast.error(describeError(cause))
    }
  }

  const submit = async (): Promise<void> => {
    if (!canSubmit) return
    const cwd = form.cwd.trim()
    if (cwd === "") {
      setReminder("workspace")
      return
    }
    const promptFile = form.promptFile.trim()
    const legacyPrompt = form.prompt.trim()
    if (promptFile === "" && legacyPrompt === "") {
      setReminder("prompt")
      return
    }
    if (promptFile !== "") {
      try {
        if (!(await flushPromptSave())) return
        const text = await commands.readTextFile({ path: promptFile })
        if (text.trim() === "") {
          setReminder("prompt")
          return
        }
      } catch {
        setReminder("unreadable")
        return
      }
    }
    onSubmit({
      ...form,
      name: form.name.trim(),
      prompt: promptFile === "" ? legacyPrompt : "",
      promptFile,
      instruction: form.instruction?.trim() ?? "",
      larkRequiredSections: form.larkRequiredSections?.trim() ?? "",
      cwd,
      validUntil: validityMode === "forever" ? null : form.validUntil
    })
    onOpenChange(false)
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[90vh] min-h-0 flex-col overflow-hidden border-border/70 p-0 shadow-2xl sm:max-w-2xl">
          <DialogHeader className="shrink-0 border-b border-border/60 px-4 pt-5 pb-4 sm:px-6 sm:pt-6">
            <DialogTitle className="text-base">
              {t(task === null ? "automation.newTitle" : "automation.editTitle")}
            </DialogTitle>
            <DialogDescription className="text-xs leading-5">{t("automation.newDesc")}</DialogDescription>
          </DialogHeader>

          <form
            id="automation-task-form"
            className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-5 sm:px-6"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <FormSection title={t("automation.sectionBasic")}>
              <ControlField label={t("automation.fieldName")} htmlFor="automation-name">
                <Input
                  id="automation-name"
                  aria-label={t("automation.fieldName")}
                  value={form.name}
                  onChange={(event) => patch({ name: event.target.value })}
                  placeholder={t("automation.fieldNamePlaceholder")}
                  autoFocus
                />
              </ControlField>

              <ControlField
                label={t("automation.fieldWorkspaceRequired")}
                htmlFor="automation-workspace"
                hint={workspaceLocked ? t("automation.workspaceLockedHint") : t("automation.workspaceRequiredHint")}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    id="automation-workspace"
                    type="button"
                    disabled={workspaceLocked}
                    onClick={() => void pickWorkspace()}
                    title={form.cwd || t("automation.workspacePickFolder")}
                    aria-label={t("automation.workspacePickFolder")}
                    className="inline-flex h-9 max-w-[360px] min-w-0 flex-1 items-center gap-1.5 rounded-md border border-input bg-background px-2.5 text-xs shadow-xs transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-70 dark:bg-input/30"
                  >
                    {workspaceLocked ? (
                      <LockIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <FolderOpenIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className={cn("truncate font-mono text-[11px]", form.cwd === "" && "text-muted-foreground")}>
                      {form.cwd || t("automation.workspacePickFolder")}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={form.fullAccess}
                    onClick={() => patch({ fullAccess: !form.fullAccess })}
                    title={t(form.fullAccess ? "automation.fullAccessOn" : "automation.fullAccessOff")}
                    className={cn(
                      "inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-xs transition-colors hover:bg-muted",
                      form.fullAccess ? "text-foreground" : "text-muted-foreground"
                    )}
                  >
                    <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    {t("automation.fieldFullAccess")}
                  </button>
                </div>
              </ControlField>

              <ControlField
                label={t("automation.fieldPromptFile")}
                htmlFor="automation-prompt-file"
                hint={promptEditorHint}
              >
                <div className="overflow-hidden rounded-lg border border-input bg-background shadow-xs transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
                  <div className="flex flex-wrap items-center gap-1 border-b border-border/60 bg-muted/30 px-2 py-1.5">
                    <button
                      type="button"
                      onClick={() => void pickPromptFile()}
                      aria-label={t("automation.promptFilePick")}
                      className="inline-flex h-7 max-w-[360px] min-w-0 items-center gap-1.5 rounded-md px-2 text-xs transition-colors hover:bg-muted"
                    >
                      <FileTextIcon className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate font-mono text-[11px]">
                        {promptFileName || t("automation.promptFilePick")}
                      </span>
                    </button>
                    {form.promptFile !== "" && (
                      <button
                        type="button"
                        onClick={() => void openExternal(form.promptFile)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted"
                      >
                        {t("automation.promptFileOpen")}
                      </button>
                    )}
                    <span
                      data-prompt-save-state={promptSaveState}
                      className="ms-auto max-w-[45%] truncate px-1 text-[10px] text-muted-foreground/70"
                      title={promptSaveError ?? undefined}
                    >
                      {promptPreviewLoading
                        ? t("automation.promptFileReading")
                        : promptSaveState === "saving"
                          ? t("automation.promptFileSaving")
                          : promptSaveState === "dirty"
                            ? t("automation.promptFileDirty")
                            : promptSaveState === "saved"
                              ? t("automation.promptFileSaved")
                              : promptSaveState === "error"
                                ? t("automation.promptFileSaveFailedShort")
                                : t("automation.promptFileRuntimeHint")}
                    </span>
                  </div>
                  <Textarea
                    id="automation-prompt-file"
                    aria-label={t("automation.fieldPromptFile")}
                    className="min-h-[220px] resize-y border-0 bg-transparent px-3 py-2.5 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
                    value={promptPreviewLoading ? t("automation.promptFileReading") : promptPreview}
                    readOnly={form.promptFile === "" || promptPreviewLoading}
                    onChange={(event) => {
                      if (form.promptFile === "") return
                      setPromptPreview(event.target.value)
                      setPromptPreviewError(null)
                      setPromptSaveError(null)
                      setPromptSaveState("dirty")
                    }}
                    onBlur={() => void flushPromptSave()}
                    placeholder={t("automation.promptFilePlaceholder")}
                  />
                </div>
                {form.promptFile === "" && form.prompt !== "" && (
                  <p className="text-[11px] leading-4 text-amber-600 dark:text-amber-300">
                    {t("automation.promptFileLegacyHint")}
                  </p>
                )}
              </ControlField>
              <ControlField
                label={t("automation.fieldInstruction")}
                htmlFor="automation-instruction"
                hint={t("automation.instructionHint")}
              >
                <Textarea
                  id="automation-instruction"
                  aria-label={t("automation.fieldInstruction")}
                  className="min-h-24 resize-y"
                  value={form.instruction ?? ""}
                  onChange={(event) => patch({ instruction: event.target.value })}
                  placeholder={t("automation.instructionPlaceholder")}
                />
              </ControlField>
            </FormSection>

            <FormSection title={t("automation.sectionSchedule")}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <ControlField label={t("automation.fieldRepeat")} htmlFor="automation-repeat">
                  <select
                    id="automation-repeat"
                    className={selectClass}
                    value={form.repeat}
                    onChange={(event) => {
                      const value = event.target.value
                      if (isRepeatRule(value)) patch({ repeat: value as RepeatRule })
                    }}
                  >
                    {REPEAT_RULES.map((rule) => (
                      <option key={rule} value={rule}>
                        {t(`automation.repeat.${rule}`)}
                      </option>
                    ))}
                  </select>
                </ControlField>
                <ControlField
                  label={t(form.repeat === "interval" ? "automation.fieldInterval" : "automation.fieldTime")}
                  htmlFor="automation-time"
                >
                  {form.repeat === "interval" ? (
                    <Input
                      id="automation-time"
                      type="number"
                      min={1}
                      value={form.intervalMinutes}
                      onChange={(event) => patch({ intervalMinutes: Math.max(1, Number(event.target.value) || 1) })}
                    />
                  ) : (
                    <Input
                      id="automation-time"
                      type="time"
                      value={form.time}
                      onChange={(event) => patch({ time: event.target.value })}
                    />
                  )}
                </ControlField>
                <ControlField label={t("automation.fieldValidity")} htmlFor="automation-validity">
                  <select
                    id="automation-validity"
                    className={selectClass}
                    value={validityMode}
                    onChange={(event) => {
                      const mode = event.target.value as "forever" | "until"
                      setValidityMode(mode)
                      if (mode === "forever") patch({ validUntil: null })
                      else if (form.validUntil === null) {
                        // 默认给一个「今天」的 ISO 日期，用户可直接改。
                        const now = new Date()
                        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
                        patch({ validUntil: today })
                      }
                    }}
                  >
                    <option value="forever">{t("automation.validityForever")}</option>
                    <option value="until">{t("automation.validityUntil")}</option>
                  </select>
                  {validityMode === "until" && (
                    <Input
                      type="date"
                      value={form.validUntil ?? ""}
                      onChange={(event) => patch({ validUntil: event.target.value || null })}
                      aria-label={t("automation.validityUntil")}
                    />
                  )}
                </ControlField>
              </div>
            </FormSection>

            <FormSection title={t("automation.sectionExecution")}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <ControlField
                  className="sm:col-span-2"
                  label={t("automation.fieldModel")}
                  htmlFor="automation-model"
                  hint={t("automation.modelHint")}
                >
                  <select
                    id="automation-model"
                    className={selectClass}
                    value={form.model}
                    onChange={(event) => {
                      const model = event.target.value
                      // 换模型必须清掉上一档 effort：档位是模型私有的，留着旧值要么被引擎拒绝，
                      // 要么被 landModelSwitch 静默改回默认，界面上却显示旧的。
                      patch({ model, effort: "", fastMode: false })
                    }}
                  >
                    <option value="">{t("automation.modelDefaultWith", { value: summaryModel })}</option>
                    {modelGroups.map((group) => (
                      <optgroup key={group.id} label={group.name}>
                        {group.options.map((option) => (
                          <option key={option.id} value={option.id} disabled={!option.available}>
                            {option.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    {modelMissing && <option value={form.model}>{form.model}</option>}
                  </select>
                </ControlField>
                <ControlField
                  label={t("automation.fieldEffort")}
                  htmlFor="automation-effort"
                  hint={effortDisabled ? t("automation.effortPickModelFirst") : undefined}
                >
                  <select
                    id="automation-effort"
                    className={selectClass}
                    value={form.effort}
                    disabled={effortDisabled}
                    onChange={(event) => patch({ effort: event.target.value })}
                  >
                    <option value="">{t("automation.effortDefaultWith", { value: summaryEffort })}</option>
                    {effortOptions.map((effort) => (
                      <option key={effort} value={effort}>
                        {effort}
                      </option>
                    ))}
                  </select>
                </ControlField>
                <ControlField label={t("automation.fieldFast")} htmlFor="automation-fast">
                  <select
                    id="automation-fast"
                    className={selectClass}
                    value={form.fastMode ? "on" : "off"}
                    disabled={!canFast}
                    onChange={(event) => patch({ fastMode: event.target.value === "on" })}
                  >
                    <option value="off">
                      {canFast ? t("automation.fastDefaultOff") : t("automation.fastUnsupported")}
                    </option>
                    {canFast && <option value="on">{t("automation.fastOn")}</option>}
                  </select>
                </ControlField>
              </div>
            </FormSection>

            <FormSection title={t("automation.sectionDelivery")} description={t("automation.sectionAdvancedHint")}>
              <div className="space-y-2">
                <span className="text-xs font-medium text-foreground/80">{t("automation.larkDeliveryModeLabel")}</span>
                <div
                  role="radiogroup"
                  aria-label={t("automation.larkDeliveryModeLabel")}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={form.larkScriptSend !== true}
                    onClick={() => patch({ larkScriptSend: false })}
                    className={cn(
                      "rounded-lg border px-3 py-2.5 text-start transition-colors",
                      form.larkScriptSend !== true
                        ? "border-primary/50 bg-primary/10"
                        : "border-border/60 hover:bg-muted/40"
                    )}
                  >
                    <span className="flex items-center justify-between gap-2 text-sm font-medium">
                      {t("automation.larkDeliveryApp")}
                      {form.larkScriptSend !== true && <CheckIcon className="size-4 text-primary" />}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">
                      {t("automation.larkDeliveryAppHint")}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={form.larkScriptSend === true}
                    onClick={() => patch({ larkScriptSend: true })}
                    className={cn(
                      "rounded-lg border px-3 py-2.5 text-start transition-colors",
                      form.larkScriptSend === true
                        ? "border-primary/50 bg-primary/10"
                        : "border-border/60 hover:bg-muted/40"
                    )}
                  >
                    <span className="flex items-center justify-between gap-2 text-sm font-medium">
                      {t("automation.larkDeliveryScript")}
                      {form.larkScriptSend === true && <CheckIcon className="size-4 text-primary" />}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">
                      {t("automation.larkDeliveryScriptHint")}
                    </span>
                  </button>
                </div>
              </div>
              {form.larkScriptSend === true && (
                <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">{t("automation.larkScriptPath")}</span>
                    <div className="flex items-center gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => void pickScript()}>
                        {t("automation.larkScriptPick")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={(form.larkScriptPath ?? "").trim() === ""}
                        onClick={openScript}
                      >
                        {t("automation.larkScriptOpen")}
                      </Button>
                    </div>
                  </div>
                  <Input
                    value={form.larkScriptPath ?? ""}
                    onChange={(event) => patch({ larkScriptPath: event.target.value })}
                    placeholder={t("automation.larkScriptPathPlaceholder")}
                    aria-label={t("automation.larkScriptPath")}
                    spellCheck={false}
                  />
                  <p className="text-[11px] leading-4 text-muted-foreground">{t("automation.larkScriptPathHint")}</p>
                  {(form.larkScriptPath ?? "").trim() === "" && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] leading-4 text-muted-foreground">
                      <span className="min-w-0 flex-1">
                        {t("automation.larkScriptFallback", {
                          path: form.promptFile.trim() || t("automation.larkScriptInlinePrompt")
                        })}
                      </span>
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="h-auto p-0 text-[11px]"
                        onClick={focusPrompt}
                      >
                        {t("automation.larkScriptEditPrompt")}
                      </Button>
                    </div>
                  )}
                  <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] leading-4 text-amber-700 dark:text-amber-300">
                    {t("automation.larkScriptSendWarning")}
                  </p>
                </div>
              )}
              {!form.larkScriptSend && (
                <div className="rounded-lg border border-border/60 bg-muted/20 px-4 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-sm font-medium text-foreground">{t("automation.fieldLark")}</span>
                      <p className="mt-0.5 text-xs leading-4 text-muted-foreground">{t("automation.larkOffHint")}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-[11px] text-muted-foreground">{t("automation.larkBroadcast")}</span>
                      <Switch
                        id="automation-lark-push"
                        checked={form.larkNotify}
                        // 没装 CLI 只锁「开」这个方向：老任务本来就开着推送，必须留一条关掉的路。
                        disabled={cliAvailable === false && !form.larkNotify}
                        onCheckedChange={(checked) => patch({ larkNotify: checked })}
                        aria-label={t("automation.larkBroadcast")}
                      />
                    </div>
                  </div>
                  {form.larkNotify && (
                    <div className="mt-3 flex items-start justify-between gap-3 rounded-md border border-border/50 bg-background/40 px-3 py-2">
                      <div className="min-w-0">
                        <span className="text-xs font-medium text-foreground">{t("automation.larkValidate")}</span>
                        <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                          {t("automation.larkValidateHint")}
                        </p>
                      </div>
                      <Switch
                        checked={form.larkValidate !== false}
                        onCheckedChange={(checked) => patch({ larkValidate: checked })}
                        aria-label={t("automation.larkValidate")}
                      />
                    </div>
                  )}
                  {/* 没装 CLI：这条链路根本走不通。给一句实话 + 一个直接跳到组件安装页的入口，
                  而不是让人对着一个永远发不出去的开关猜（2026-11-08）。 */}
                  {cliAvailable === false && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-amber-500/10 px-3 py-2">
                      <p className="min-w-0 flex-1 text-[11px] leading-4 text-amber-600">
                        {t("automation.larkCliMissing")}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 shrink-0 bg-background px-2 text-[11px]"
                        onClick={() => onOpenExtensions?.()}
                      >
                        {t("automation.larkCliInstall")}
                      </Button>
                    </div>
                  )}
                  {form.larkNotify && (
                    <div className="mt-3 space-y-3 border-t border-border/50 pt-3">
                      <div className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <ControlField
                            label={t("automation.larkDeliveryMode")}
                            htmlFor="automation-lark-delivery-mode"
                            hint={t(
                              form.larkDeliveryMode === "artifact"
                                ? "automation.larkDeliveryArtifactHint"
                                : "automation.larkDeliverySummaryHint"
                            )}
                          >
                            <select
                              id="automation-lark-delivery-mode"
                              className={selectClass}
                              value={form.larkDeliveryMode ?? "summary"}
                              onChange={(event) =>
                                patch({ larkDeliveryMode: event.target.value === "artifact" ? "artifact" : "summary" })
                              }
                            >
                              <option value="artifact">{t("automation.larkDeliveryArtifact")}</option>
                              <option value="summary">{t("automation.larkDeliverySummary")}</option>
                            </select>
                          </ControlField>
                          <ControlField
                            label={t("automation.fieldLarkFormat")}
                            htmlFor="automation-lark-format"
                            hint={t(
                              form.larkMessageFormat === "text"
                                ? "automation.larkFormatTextHint"
                                : "automation.larkFormatHint"
                            )}
                          >
                            <select
                              id="automation-lark-format"
                              className={selectClass}
                              value={form.larkMessageFormat ?? "markdown"}
                              onChange={(event) =>
                                patch({ larkMessageFormat: event.target.value === "text" ? "text" : "markdown" })
                              }
                            >
                              <option value="markdown">{t("automation.larkFormatMarkdown")}</option>
                              <option value="text">{t("automation.larkFormatText")}</option>
                            </select>
                          </ControlField>
                        </div>
                        <p className="text-[11px] leading-4 text-muted-foreground">
                          {t("automation.deliveryChoiceIndependent")}
                        </p>
                      </div>
                      {form.larkValidate !== false && form.larkDeliveryMode === "artifact" && (
                        <div className="rounded-md border border-border/50 bg-background/40 p-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <label
                                htmlFor="automation-lark-require-images"
                                className="text-xs font-medium text-foreground"
                              >
                                {t("automation.larkRequireImages")}
                              </label>
                              <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                                {t("automation.larkRequireImagesHint")}
                              </p>
                            </div>
                            <Switch
                              id="automation-lark-require-images"
                              checked={form.larkRequireImages ?? false}
                              onCheckedChange={(checked) => patch({ larkRequireImages: checked })}
                              aria-label={t("automation.larkRequireImages")}
                            />
                          </div>
                        </div>
                      )}
                      {form.larkValidate !== false && (
                        <ControlField
                          label={t("automation.larkRequiredSections")}
                          htmlFor="automation-lark-required-sections"
                          hint={t("automation.larkRequiredSectionsHint")}
                        >
                          <Textarea
                            id="automation-lark-required-sections"
                            aria-label={t("automation.larkRequiredSections")}
                            className="min-h-20 resize-y"
                            value={form.larkRequiredSections ?? ""}
                            onChange={(event) => patch({ larkRequiredSections: event.target.value })}
                          />
                        </ControlField>
                      )}
                      <p className="text-[11px] leading-4 text-muted-foreground">{t("automation.larkSafetyHint")}</p>
                      {form.larkValidate === false && (
                        <p className="text-[11px] leading-4 text-muted-foreground">
                          {t("automation.larkValidateOffHint")}
                        </p>
                      )}
                      {/* 读不到本人不是错误：机器人身份发群聊根本不需要本人登录。所以只在
                      「检查完了 + 没本人 + 一个收件人都没加」时给一句低调提示，不用黄色告警；
                      装好了 CLI 只是没登录时，顺手给个去组件页登录的入口。 */}
                      {authChecked && selfTarget === null && form.larkTargets.length === 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="min-w-0 flex-1 text-[11px] leading-4 text-muted-foreground">
                            {t("automation.larkAuthMissing")}
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-6 shrink-0 px-2 text-[11px]"
                            onClick={() => onOpenExtensions?.()}
                          >
                            {t("automation.larkOpenComponent")}
                          </Button>
                        </div>
                      )}
                      <div className="space-y-2">
                        <span className="text-xs font-medium text-foreground/80">
                          {t("automation.fieldLarkIdentity")}
                        </span>
                        <div
                          role="group"
                          aria-label={t("automation.fieldLarkIdentity")}
                          className="overflow-hidden rounded-md border border-input bg-background/60 dark:bg-input/20"
                        >
                          <div className="flex items-center justify-between gap-3 px-3 py-2">
                            <span className="text-xs font-medium text-foreground">
                              {t("automation.larkIdentityBot")}
                            </span>
                            <Switch
                              checked={form.larkIdentity === "bot"}
                              onCheckedChange={(checked) => {
                                if (checked) patch({ larkIdentity: "bot" })
                              }}
                              aria-label={t("automation.larkIdentityBot")}
                            />
                          </div>
                          <div className="flex items-center justify-between gap-3 border-t border-border/50 px-3 py-2">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="text-xs font-medium text-foreground">
                                {t("automation.larkIdentityUser")}
                              </span>
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <button
                                      type="button"
                                      aria-label={t("automation.larkUserPermissionHint")}
                                      className="flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
                                    >
                                      <CircleAlertIcon className="size-3.5" aria-hidden="true" />
                                    </button>
                                  }
                                />
                                <TooltipContent className="max-w-64 text-balance">
                                  {t("automation.larkUserPermissionHint")}
                                </TooltipContent>
                              </Tooltip>
                            </span>
                            <Switch
                              checked={form.larkIdentity === "user"}
                              disabled={cliAvailable === false}
                              onCheckedChange={(checked) => {
                                if (!checked) {
                                  patch({ larkIdentity: "bot" })
                                  return
                                }
                                setUserPermissionOpen(true)
                              }}
                              aria-label={t("automation.larkIdentityUser")}
                            />
                          </div>
                        </div>
                        <p className="text-[11px] leading-4 text-muted-foreground">
                          {t("automation.larkIdentityHint")}
                        </p>
                      </div>
                      {selfTarget !== null && (
                        <div className="flex items-center justify-between gap-3 rounded-md border border-border/50 bg-background/60 px-3 py-2">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-foreground">
                              {t("automation.larkSelfSend")}
                            </div>
                            <div className="truncate text-[11px] text-muted-foreground">
                              {t("automation.larkSelfSendHint", { name: selfTarget.name })}
                            </div>
                          </div>
                          <Switch
                            checked={form.larkTargets.some((entry) => entry.id === selfTarget.id)}
                            onCheckedChange={(checked) =>
                              patch({
                                larkTargets: checked
                                  ? [selfTarget, ...form.larkTargets.filter((entry) => entry.id !== selfTarget.id)]
                                  : form.larkTargets.filter((entry) => entry.id !== selfTarget.id)
                              })
                            }
                            aria-label={t("automation.larkSelfSend")}
                          />
                        </div>
                      )}
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-foreground/80">
                          {t("automation.fieldLarkTargets")}
                        </span>
                        <LarkTargetPicker
                          targets={form.larkTargets}
                          onChange={(next) => patch({ larkTargets: next })}
                          disabled={!open}
                        />
                        <p className="text-[11px] leading-4 text-muted-foreground">
                          {form.larkTargets.length === 0 ? t("automation.larkNoTarget") : t("automation.larkHint")}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}
              <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <label htmlFor="automation-lark-alert" className="text-sm font-medium text-foreground">
                      {t("automation.larkAlertOnFailure")}
                    </label>
                    <p className="mt-0.5 text-xs leading-4 text-muted-foreground">{t("automation.larkAlertHint")}</p>
                  </div>
                  <Switch
                    id="automation-lark-alert"
                    checked={form.larkAlertOnFailure ?? true}
                    onCheckedChange={(checked) => patch({ larkAlertOnFailure: checked })}
                    aria-label={t("automation.larkAlertOnFailure")}
                  />
                </div>
                {form.larkAlertOnFailure !== false && (
                  <p className="text-[11px] leading-4 text-muted-foreground">
                    {selfTarget !== null
                      ? t("automation.larkAlertSelf", { name: selfTarget.name })
                      : t("automation.larkAlertLoginRequired")}
                  </p>
                )}
              </div>
            </FormSection>
          </form>
          <DialogFooter className="shrink-0 gap-2 border-t border-border/60 bg-muted/10 px-4 py-3 sm:px-6 sm:py-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("actions.cancel")}
            </Button>
            <Button
              type="submit"
              form="automation-task-form"
              disabled={!canSubmit}
              className={cn(!canSubmit && "opacity-50")}
            >
              {t("actions.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <LarkUserPermissionDialog
        open={userPermissionOpen}
        onOpenChange={setUserPermissionOpen}
        onGranted={() => patch({ larkIdentity: "user" })}
        onOpenExtensions={onOpenExtensions}
      />
      <AlertDialog open={reminder !== null} onOpenChange={(next) => !next && setReminder(null)}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{reminderTitle}</AlertDialogTitle>
            <AlertDialogDescription>{reminderDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const action = reminder
                setReminder(null)
                if (action === "workspace") void pickWorkspace()
                else void pickPromptFile()
              }}
            >
              {reminder === "workspace" ? t("automation.workspacePickFolder") : t("automation.promptFilePick")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
