// 1.8.0 克制风格：外观材质入口和原生材质已下线。主界面始终使用实体表面；
// 旧版 aero / liquid-glass 的存储值会在启动时归一为 solid。

const STORAGE_KEY = "alwith:appearance-mode"
const LEGACY_KEYS = [
  "alwith:appearance-transparency",
  "alwith:appearance-transparency:solid",
  "alwith:appearance-transparency:liquid-glass",
  "alwith:appearance-optimal-default"
]

try {
  localStorage.setItem(STORAGE_KEY, "solid")
  for (const key of LEGACY_KEYS) localStorage.removeItem(key)
} catch {
  // 存储不可用：本次运行就是默认的实体纯色。
}

function paint(): void {
  if (typeof document === "undefined") return
  document.documentElement.dataset.appearance = "solid"
  delete document.documentElement.dataset.appearanceFallback
}

paint()

export function startAppearanceMode(): () => void {
  paint()
  return () => undefined
}
