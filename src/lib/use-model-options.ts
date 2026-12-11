/**
 * 设置窗口里 ①②④ 三处选择器、以及聊天内的分工面板，共用同一个数据入口。
 *
 * 这里刻意只做一件事：把当前窗口能拿到的状态（provider snapshot + 引擎目录 / 会话目录）
 * 交给 `resolveModelOptions`。候选集规则、能力口径、名称清洗、分组与排序一律在那个纯函数里，
 * 本文件不写任何模型清单或筛选条件。聊天输入框（③）与分工面板通过同一个纯函数取数，因此
 * 各处的 `groups` / `options` / `signature` 完全一致。
 */

import type * as acp from "@agentclientprotocol/sdk/experimental/v2/unstable"
import { useMemo, useSyncExternalStore } from "react"

import { type ModelOptionsNative, type ModelOptionsResult, resolveModelOptions } from "@/lib/model-options"
import { providerSnapshotValue, subscribeProviderSnapshot } from "@/lib/providers"
import { type SettingsNativeModels, useSettingsNativeModels } from "@/lib/settings-bridge"
import { useProviders } from "@/lib/use-providers"

/** 把桥上的目录形状收敛成统一出口的入参形状（只保留能力元数据）。 */
function toNative(value: SettingsNativeModels | null | undefined): ModelOptionsNative | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  return {
    name: value.name,
    sourceKind: value.sourceKind,
    models: value.models.map((model) => ({
      id: model.id,
      label: model.label,
      efforts: [...model.efforts],
      defaultEffort: model.defaultEffort
    }))
  }
}

/**
 * 设置窗口唯一的模型选项来源。
 *
 * `selectedId` 只影响勾选态，不影响候选集；不传时四处都拿同一份全量候选，由各自的
 * `ModelOptionsSelect` 用 `value` 决定当前项。
 */
export function useModelOptions(selectedId: string | null = null): ModelOptionsResult {
  const snapshot = useProviders()
  const native = useSettingsNativeModels()
  return useMemo(
    () =>
      resolveModelOptions({
        providerSnapshot: snapshot,
        native: toNative(native),
        selectedId
      }),
    [snapshot, native, selectedId]
  )
}

/**
 * 主窗口（聊天 / 分工）的模型选项来源。
 *
 * 与设置窗口的 `useModelOptions()` 只差引擎目录的来源：主窗口持有当前会话的
 * `configOptions`，设置窗口通过桥接拿到同一份目录。两者都先把 provider snapshot 交给
 * `resolveModelOptions`，所以供应商分组、顺序、图标、Effort 与设置页完全一致；不会再让
 * 聊天内的分工面板自己从会话目录拼一份网关清单。
 */
export function useSessionModelOptions(
  sessionOptions: readonly acp.SessionConfigOption[] | null | undefined,
  selectedId: string | null = null
): ModelOptionsResult {
  // The main window already loads the provider snapshot once. Reusing that store here avoids a
  // second Tauri listener inside every composer and keeps tests and the floating window free of an
  // extra IPC round trip; the settings window still owns `useProviders` for its own bootstrap.
  const snapshot = useSyncExternalStore(subscribeProviderSnapshot, providerSnapshotValue, providerSnapshotValue)
  return useMemo(
    () =>
      resolveModelOptions({
        providerSnapshot: snapshot,
        sessionOptions,
        selectedId
      }),
    [snapshot, sessionOptions, selectedId]
  )
}
