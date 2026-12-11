//! 在线 BI 的原生视图。
//!
//! An `<iframe>` cannot work here: WKWebView treats a cross-site frame as third-party, so the
//! dashboard's session cookies (`_streamlit_user`) are never stored and every sign-in is dropped.
//! A native view loads the board as a top-level document under its own origin, so cookies behave.
//!
//! It is a **child window**, not `Window::add_child`: Tauri decides a window "is a WebviewWindow"
//! by checking that every webview in it shares the window's label. Adding a second webview named
//! `online-bi-embed` to the main window made that check fail, and every command taking
//! `tauri::WebviewWindow` started returning "current webview is not a WebviewWindow" — the
//! sidebar's own requests included. A separate window leaves the main window's shape untouched.
//!
//! Coordinates: the front end measures the preview slot in CSS pixels. A child window is placed in
//! screen coordinates, so the main window's inner position (physical) is divided by the scale
//! factor and added.

use std::sync::{
    Mutex, OnceLock,
    atomic::{AtomicBool, Ordering},
};

use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    webview::PageLoadEvent,
};

const LABEL: &str = "online-bi-embed";
const BI_SESSION_COOKIE: &str = "bi_password_session";
const BI_SSO_HANDOFF_COOKIE: &str = "__Host-bi-sso-handoff";
const SSO_SESSION_COOKIE: &str = "KEYCLOAK_SESSION";
const DARK_THEME_CSS: &str = include_str!("online_bi_theme.css");
static BI_THEME: OnceLock<Mutex<String>> = OnceLock::new();
static BI_PAGE_READY: OnceLock<Mutex<bool>> = OnceLock::new();
static BI_REQUESTED_URL: OnceLock<Mutex<Option<String>>> = OnceLock::new();
type BiRect = (f64, f64, f64, f64);
static BI_RECT: OnceLock<Mutex<Option<BiRect>>> = OnceLock::new();
static LAST_SIGNED_IN: AtomicBool = AtomicBool::new(false);
// The host may hide the native view for a dialog or while its slot is off-screen. Keep the
// requested state separately from the AppKit visibility so a focus change can restore an overlay
// that the parent window raised above, without ever showing a view the host asked to hide.
static BI_DESIRED_VISIBLE: AtomicBool = AtomicBool::new(false);

fn theme_state() -> &'static Mutex<String> {
    BI_THEME.get_or_init(|| Mutex::new("light".into()))
}

fn normalized_theme(theme: &str) -> &'static str {
    match theme {
        "dark" => "dark",
        "native" => "native",
        _ => "light",
    }
}

fn remember_theme(theme: &str) -> String {
    let theme = normalized_theme(theme).to_string();
    *theme_state().lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = theme.clone();
    theme
}

fn current_theme() -> String {
    theme_state().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
}

fn page_ready_state() -> &'static Mutex<bool> {
    BI_PAGE_READY.get_or_init(|| Mutex::new(false))
}

fn remember_page_ready(ready: bool) {
    *page_ready_state().lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = ready;
}

fn current_page_ready() -> bool {
    *page_ready_state().lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn requested_url_state() -> &'static Mutex<Option<String>> {
    BI_REQUESTED_URL.get_or_init(|| Mutex::new(None))
}

fn current_requested_url() -> Option<String> {
    requested_url_state().lock().ok().and_then(|url| url.clone())
}

fn remember_requested_url(url: &str) {
    if let Ok(mut slot) = requested_url_state().lock() {
        *slot = Some(url.to_string());
    }
}

fn remember_rect(x: f64, y: f64, width: f64, height: f64) {
    if let Ok(mut slot) = BI_RECT.get_or_init(|| Mutex::new(None)).lock() {
        *slot = Some((x, y, width, height));
    }
}

fn current_rect() -> Option<BiRect> {
    BI_RECT.get_or_init(|| Mutex::new(None)).lock().ok().and_then(|slot| *slot)
}

/// Re-glue the child window after the main window moves or resizes. It is a separate native
/// window, so macOS does not move it with the parent automatically.
pub fn reposition(app: &AppHandle) {
    let Some(view) = existing(app) else {
        return;
    };
    let Some((x, y, width, height)) = current_rect() else {
        return;
    };
    let _ = place(app, &view, x, y, width, height);
    raise_if_desired(app);
}

/// Puts the BI child window back above the main window without making it key.
///
/// `show()` maps to `makeKeyAndOrderFront`, so using it to re-assert geometry steals keyboard
/// focus from the host. Clicking the host then returns focus to the parent, and on macOS that can
/// leave the child ordered behind it: the BI frame looks blank even though the webview is alive.
/// `orderFront:` only restores the stacking order; the next click inside BI still focuses it.
#[cfg(target_os = "macos")]
fn order_front_without_focus(view: &WebviewWindow) {
    let handle = view.clone();
    if let Err(error) = view.run_on_main_thread(move || {
        if let Ok(pointer) = handle.ns_window() {
            // SAFETY: the live Tauri window is retained and accessed on AppKit's main thread.
            let native = unsafe { &*(pointer as *const objc2_app_kit::NSWindow) };
            native.orderFront(None);
        }
    }) {
        log::error!("Cannot order the online BI window front: {error}");
    }
}

#[cfg(not(target_os = "macos"))]
fn order_front_without_focus(view: &WebviewWindow) {
    if let Err(error) = view.show() {
        log::error!("Cannot show the online BI window: {error}");
    }
}

fn set_view_visible(view: &WebviewWindow, visible: bool) -> Result<(), String> {
    if visible {
        order_front_without_focus(view);
        Ok(())
    } else {
        view.hide().map_err(|error| error.to_string())
    }
}

/// macOS 26's WKWebView compositor can stop presenting frames while the DOM stays live (wry#1848).
/// A one-pixel frame change is the only reliable AppKit-side nudge: it invalidates the backing
/// layer without navigating, reloading, or touching the BI cookie jar. Restore the exact frame in
/// the same main-thread turn so the change is not visible as a layout jump.
#[cfg(target_os = "macos")]
fn repaint_native(view: &WebviewWindow) {
    let handle = view.clone();
    if let Err(error) = view.run_on_main_thread(move || {
        if let Ok(pointer) = handle.ns_window() {
            // SAFETY: the live Tauri window is retained and accessed on AppKit's main thread.
            let native = unsafe { &*(pointer as *const objc2_app_kit::NSWindow) };
            let frame = native.frame();
            let mut nudged = frame;
            nudged.size.width += 1.0;
            native.setFrame_display(nudged, false);
            native.setFrame_display(frame, false);
            native.orderFront(None);
        }
    }) {
        log::error!("Cannot repaint the online BI window: {error}");
    }
}

#[cfg(not(target_os = "macos"))]
fn repaint_native(_view: &WebviewWindow) {}

/// Called when the main window becomes key again. The BI child is an OS-level overlay, so it must
/// be re-ordered above the parent after the click that moved focus back to the host.
pub fn raise_if_desired(app: &AppHandle) {
    if !BI_DESIRED_VISIBLE.load(Ordering::Relaxed) {
        return;
    }
    if let Some(view) = existing(app) {
        order_front_without_focus(&view);
        repaint_native(&view);
    }
}

#[derive(Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OnlineBiPageState {
    pub ready: bool,
    pub signed_in: bool,
    pub url: String,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct OnlineBiPageLoadEvent {
    phase: &'static str,
    signed_in: bool,
    url: String,
}

fn is_auth_cookie(name: &str, value: &str) -> bool {
    !value.is_empty() && matches!(name, BI_SESSION_COOKIE | BI_SSO_HANDOFF_COOKIE | SSO_SESSION_COOKIE)
}

fn page_state(view: &WebviewWindow) -> OnlineBiPageState {
    let url = view.url().map(|value| value.to_string()).unwrap_or_default();
    // Password sign-in sets `bi_password_session`; the current SSO flow sets the Keycloak session
    // on the SSO host plus a first-party handoff cookie on bi.finture.id. Reading every cookie in
    // this dedicated native view's jar is safe: it only ever loads BI and its SSO provider.
    let signed_in =
        view.cookies().is_ok_and(|cookies| cookies.iter().any(|cookie| is_auth_cookie(cookie.name(), cookie.value())));
    LAST_SIGNED_IN.store(signed_in, Ordering::Relaxed);
    OnlineBiPageState { ready: current_page_ready(), signed_in, url }
}

fn parsed(url: &str) -> Result<tauri::Url, String> {
    url.parse().map_err(|error| format!("invalid url: {error}"))
}

fn existing(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window(LABEL)
}

/// Turns the slot's CSS pixels into screen coordinates and resizes the window onto it.
fn place(app: &AppHandle, view: &tauri::WebviewWindow, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    let main = app.get_window("main").ok_or("main window is missing")?;
    let scale = main.scale_factor().map_err(|error| error.to_string())?;
    let origin = main.inner_position().map_err(|error| error.to_string())?;
    let inner = main.inner_size().map_err(|error| error.to_string())?;
    if !(x.is_finite() && y.is_finite() && width.is_finite() && height.is_finite()) {
        return Err("invalid online BI geometry".into());
    }
    let max_width = (inner.width as f64 / scale).max(2.0);
    let max_height = (inner.height as f64 / scale).max(2.0);
    let x = x.clamp(0.0, (max_width - 2.0).max(0.0));
    let y = y.clamp(0.0, (max_height - 2.0).max(0.0));
    let width = width.clamp(2.0, (max_width - x).max(2.0));
    let height = height.clamp(2.0, (max_height - y).max(2.0));
    view.set_position(LogicalPosition::new((origin.x as f64) / scale + x, (origin.y as f64) / scale + y))
        .map_err(|error| error.to_string())?;
    view.set_size(LogicalSize::new(width, height)).map_err(|error| error.to_string())?;
    remember_rect(x, y, width, height);
    Ok(())
}

/// Fills the dashboard's email field with the account already signed in to the app.
///
/// The board is a Streamlit page rendered after load, so the input appears late and re-renders;
/// the script uses the native value setter (React-style controlled inputs ignore a plain
/// assignment), retries briefly, and never overwrites something the reader typed.
fn prefill_login_email(email: &str) -> String {
    let literal = serde_json::to_string(email).unwrap_or_else(|_| "\"\"".into());
    format!(
        r#"(() => {{
  const email = {literal};
  let tries = 0;
  const fill = () => {{
    const input = document.querySelector(
      'input[type="email"], input[autocomplete="username"], input[placeholder*="邮箱"], input[placeholder*="mail"], input[type="text"]'
    );
    if (!input) return false;
    if (!input.value) {{
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(input, email);
      input.dispatchEvent(new Event("input", {{ bubbles: true }}));
      input.dispatchEvent(new Event("change", {{ bubbles: true }}));
    }}
    return true;
  }};
  const timer = setInterval(() => {{
    if (fill() || ++tries > 80) clearInterval(timer);
  }}, 250);
  document.addEventListener("focusin", (event) => {{
    const target = event.target;
    if (target instanceof HTMLInputElement && target.value === "") fill();
  }}, true);
}})();"#
    )
}

/// Applies the host app's light/dark appearance to the third-party BI document.
///
/// Streamlit's `embed_options=dark_theme` is ignored because this BI ships a custom theme. The
/// stylesheet maps the BI's own `--c-*` tokens and the Streamlit test ids onto a dark palette;
/// Plotly charts are re-laid out so their paper/axes stay readable, while ECharts canvases (which
/// cannot be recoloured from CSS) get a hue-preserving invert filter. Light mode simply removes the
/// `data-alwith-bi-theme` attribute, leaving the BI's original theme untouched.
fn theme_script(theme: &str) -> String {
    let theme = normalized_theme(theme);
    if theme == "native" {
        return native_theme_script();
    }
    let css = serde_json::to_string(DARK_THEME_CSS).unwrap_or_else(|_| "\"\"".into());
    let iframe_css = serde_json::to_string(
        r#"
        html, body { background: #1f1f1f !important; color: #ffffff !important; color-scheme: dark !important; }
        body :is(div, span, p, label, li, small, strong, button) { color: #ffffff !important; }
        table, thead, tbody, tr, th, td { background: #1f1f1f !important; color: #ffffff !important; border-color: #3a3a3a !important; }
        tr:nth-child(even), tr:nth-child(even) td { background: #242424 !important; }
        th { background: #242424 !important; }
        :is([data-testid="stPlotlyChart"], [data-testid="stVegaLiteChart"], [data-testid="stArrowVegaLiteChart"], [data-testid="stChart"], [data-testid="stEChartsChart"], .js-plotly-plot, .stEChartsChart, [class*="echarts"], [class*="chart-container"]) { background: #1f1f1f !important; background-image: none !important; }
        .js-plotly-plot .main-svg { background: transparent !important; }
        .js-plotly-plot .bg, .js-plotly-plot .plotbg { fill: #1f1f1f !important; }
        .js-plotly-plot .gridlayer path, .js-plotly-plot .zerolinelayer path, .js-plotly-plot .axislayer-above path { stroke: #3a3a3a !important; }
        .js-plotly-plot .axislayer-above .xtick text, .js-plotly-plot .axislayer-above .ytick text, .js-plotly-plot .legendtext, .js-plotly-plot .annotation-text { fill: #e6e9ef !important; }
        :is([data-testid="stPlotlyChart"], [data-testid="stVegaLiteChart"], [data-testid="stArrowVegaLiteChart"], [data-testid="stChart"], [data-testid="stEChartsChart"], .stEChartsChart, [class*="echarts"], [class*="chart-container"]) canvas, [data-testid="stDataFrame"] canvas { background: #1f1f1f !important; filter: invert(0.88) hue-rotate(180deg); }
        :is([data-testid="stEChartsChart"], .stEChartsChart, [class*="echarts"]) svg { filter: invert(0.88) hue-rotate(180deg); }
        button { color: #ffffff !important; }
        a { color: #00c29a !important; }
        "#,
    )
    .unwrap_or_else(|_| "\"\"".into());
    let template = r#"
(() => {
  const theme = "__THEME__";
  const css = __CSS__;
  const iframeCss = __IFRAME_CSS__;
  let bootTries = 0;
  const boot = () => {
  const root = document.documentElement;
  if (!root) {
    if (++bootTries < 200) setTimeout(boot, 16);
    return;
  }
  root.setAttribute('data-alwith-bi-theme', theme);
  window.__alwithBiDarkenEnabled = theme === 'dark';
  if (theme !== 'dark') {
    for (const el of document.querySelectorAll('[data-alwith-darkened], [data-alwith-selected]')) {
      el.removeAttribute('data-alwith-darkened');
      el.removeAttribute('data-alwith-selected');
      el.style.removeProperty('background-color');
      el.style.removeProperty('background-image');
      el.style.removeProperty('border-color');
      el.style.removeProperty('box-shadow');
      el.style.removeProperty('color');
    }
    for (const el of window.__alwithInlineSurfaces || []) {
      el.style.removeProperty('background-color');
      el.style.removeProperty('background-image');
      el.style.removeProperty('border-color');
      el.style.removeProperty('box-shadow');
      el.style.removeProperty('color');
    }
    window.__alwithInlineSurfaces?.clear?.();
  }
  if (theme !== 'dark') {
    // Inline selected styles must not survive a switch back to the light BI theme.
    for (const el of window.__alwithInlineSurfaces || []) {
      el.style.removeProperty('background-color');
      el.style.removeProperty('background-image');
      el.style.removeProperty('border-color');
      el.style.removeProperty('box-shadow');
      el.style.removeProperty('color');
    }
    window.__alwithInlineSurfaces?.clear?.();
  }
  let style = document.getElementById('alwith-bi-theme');
  if (!style) {
    style = document.createElement('style');
    style.id = 'alwith-bi-theme';
  }
  style.textContent = css;
  (document.head || root).appendChild(style);

  const activeTheme = () => document.documentElement.getAttribute('data-alwith-bi-theme') === 'dark' ? 'dark' : 'light';
  const isReportFrame = (frame) => frame.hasAttribute('srcdoc') || frame.title === 'st.iframe';

  function themeFrame(frame) {
    try {
      if (!isReportFrame(frame)) return;
      const doc = frame.contentDocument;
      if (!doc) return;
      const frameRoot = doc.documentElement;
      if (!frameRoot) return;
      if (activeTheme() === 'dark') {
        frameRoot.setAttribute('data-alwith-bi-theme', 'dark');
        let frameStyle = doc.getElementById('alwith-bi-theme');
        if (!frameStyle) {
          frameStyle = doc.createElement('style');
          frameStyle.id = 'alwith-bi-theme';
        }
        frameStyle.textContent = iframeCss;
        (doc.head || frameRoot).appendChild(frameStyle);
      } else {
        frameRoot.removeAttribute('data-alwith-bi-theme');
        doc.getElementById('alwith-bi-theme')?.remove();
      }
    } catch (_) {
      // Sandboxed report iframes without same-origin access keep their own palette.
    }
  }

  function bindFrame(frame) {
    if (!isReportFrame(frame) || frame.dataset.alwithThemeBound) return;
    frame.dataset.alwithThemeBound = 'true';
    // The document-level capture listener below handles iframes created after this call.
    // This per-frame hook is a fallback for browsers/WebKit versions that do not expose
    // iframe load events during the capture phase.
    frame.addEventListener('load', () => window.__alwithBiThemeFrame?.(frame));
  }

  function themeFrames() {
    for (const frame of document.querySelectorAll('iframe')) {
      themeFrame(frame);
      bindFrame(frame);
    }
  }

  // Streamlit replaces report iframes when a board tab changes. Bind once, not per frame, so
  // newly inserted srcdoc reports inherit the active palette immediately after their first load.
  window.__alwithBiThemeFrame = themeFrame;
  if (!window.__alwithBiThemeLoadBound) {
    window.__alwithBiThemeLoadBound = true;
    document.addEventListener('load', (event) => {
      const target = event.target;
      if (target && target.tagName === 'IFRAME') window.__alwithBiThemeFrame?.(target);
    }, true);
  }

  function applyPlots() {
    themeFrames();
    const active = document.documentElement.getAttribute('data-alwith-bi-theme') === 'dark' ? 'dark' : 'light';
    if (active !== 'dark') {
      for (const el of document.querySelectorAll('.js-plotly-plot')) {
        const saved = el.__alwithLightLayout;
        if (saved && window.Plotly) {
          try { window.Plotly.relayout(el, saved); } catch (_) {}
          delete el.__alwithLightLayout;
        }
        delete el.__alwithTheme;
      }
      return;
    }
    if (!window.Plotly) return;
    for (const el of document.querySelectorAll('.js-plotly-plot')) {
      const paper = el._fullLayout && el._fullLayout.paper_bgcolor;
      if (el.__alwithTheme === 'dark' && (paper === '#1f1f1f' || paper === 'rgb(31, 31, 31)')) continue;
      if (!el.__alwithLightLayout) {
        try { el.__alwithLightLayout = JSON.parse(JSON.stringify(el.layout || {})); }
        catch (_) { el.__alwithLightLayout = {}; }
      }
      try {
        window.Plotly.relayout(el, {
          paper_bgcolor: '#1f1f1f',
          plot_bgcolor: '#1f1f1f',
          'font.color': '#ffffff',
          'xaxis.gridcolor': '#3a3a3a',
          'xaxis.zerolinecolor': '#3a3a3a',
          'xaxis.linecolor': '#3a3a3a',
          'xaxis.tickfont.color': '#b3b3b3',
          'yaxis.gridcolor': '#3a3a3a',
          'yaxis.zerolinecolor': '#3a3a3a',
          'yaxis.linecolor': '#3a3a3a',
          'yaxis.tickfont.color': '#b3b3b3',
          'legend.font.color': '#ffffff',
          'legend.bgcolor': 'rgba(0,0,0,0)',
          'hoverlabel.bgcolor': '#2a2a2a',
          'hoverlabel.bordercolor': '#3a3a3a',
          'hoverlabel.font.color': '#ffffff'
        });
        el.__alwithTheme = 'dark';
      } catch (_) {}
    }
  }
  applyPlots();
  // Charts often mount after the first paint. Probe a few bounded times instead of observing the
  // whole Streamlit body: a subtree MutationObserver plus Plotly.relayout on every mutation kept
  // WebKit re-resolving styles on large dashboards and made refresh feel frozen.
  for (const delay of [800, 2_000, 5_000]) setTimeout(applyPlots, delay);

  if (!window.__alwithBiThemeStyleObserver && document.head) {
    window.__alwithBiThemeStyleObserver = new MutationObserver(() => {
      const current = document.getElementById('alwith-bi-theme');
      if (!current) {
        (document.head || document.documentElement).appendChild(style);
      } else if (document.head.lastElementChild !== current) {
        // Keep the app palette after the BI's own styles. The custom BI menu writes its
        // dark text with !important rules, so source order matters when specificity ties.
        document.head.appendChild(current);
      }
    });
    window.__alwithBiThemeStyleObserver.observe(document.head, { childList: true });
  }
  };
  // macOS 26 WKWebView can freeze its presented frame while the DOM keeps running (wry#1848).
  // Promote the root to a compositor layer for one frame on each interaction; this invalidates the
  // stale backing without reloading the Streamlit session or changing layout.
  const nudgeRepaint = () => {
    const root = document.documentElement;
    if (!root) return;
    root.style.transform = 'translateZ(0)';
    requestAnimationFrame(() => { root.style.transform = ''; });
  };
  if (!window.__alwithBiRepaintBound) {
    window.__alwithBiRepaintBound = true;
    document.addEventListener('pointerdown', nudgeRepaint, true);
    document.addEventListener('click', nudgeRepaint, true);
  }
  // Some BI widgets render a light surface through generated emotion classes or inline styles,
  // which a static stylesheet cannot name. Mark any remaining light button/row in the sidebar or
  // floating control layer, then let the dark stylesheet repaint it. The selected row also gets
  // the green selected treatment instead of white-on-white.
  const isLightSurface = (color) => {
    const match = String(color || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!match) return false;
    const alpha = match[4] === undefined ? 1 : parseFloat(match[4]);
    return alpha > 0.5 && +match[1] > 215 && +match[2] > 215 && +match[3] > 215;
  };
  const selectedOn = (el) =>
    el.getAttribute('aria-current') === 'page' ||
    el.getAttribute('aria-selected') === 'true' ||
    el.getAttribute('aria-pressed') === 'true' ||
    el.getAttribute('data-selected') === 'true' ||
    el.getAttribute('data-active') === 'true';
  const markSelected = (el) => {
    el.setAttribute('data-alwith-selected', '');
    // Generated BI skins occasionally beat attribute-selector CSS with their own !important
    // background. Set the selected fill inline as well; this is the visible state of a report row,
    // and it is rolled back above when the light theme is restored.
    paintSurface(el, true);
    let parent = el.parentElement;
    while (parent && parent !== document.body) {
      if (isLightSurface(getComputedStyle(parent).backgroundColor)) {
        parent.setAttribute('data-alwith-selected', '');
        break;
      }
      parent = parent.parentElement;
    }
  };
  const paintSurface = (el, selected) => {
    window.__alwithInlineSurfaces ??= new Set();
    window.__alwithInlineSurfaces.add(el);
    el.toggleAttribute('data-alwith-selected', selected);
    el.toggleAttribute('data-alwith-darkened', !selected);
    el.style.setProperty('background-color', selected ? 'rgba(0, 194, 154, 0.16)' : '#242424', 'important');
    el.style.setProperty('background-image', 'none', 'important');
    el.style.setProperty('border-color', selected ? '#009273' : '#3a3a3a', 'important');
    el.style.setProperty('box-shadow', selected ? 'inset 3px 0 0 0 #00c29a' : 'none', 'important');
    if (selected) el.style.setProperty('color', '#00c29a', 'important');
    else el.style.removeProperty('color');
  };
  const selectedRowKey = 'alwith-bi-selected-row';
  const rowLabel = (el) => String(el.textContent || '').replace(/\s+/g, ' ').trim();
  const rowInSidebar = (el) => {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const box = el.getBoundingClientRect();
    return (
      box.width >= 120 &&
      box.height >= 20 &&
      box.height <= 90 &&
      box.left >= 0 &&
      box.right <= window.innerWidth * 0.42
    );
  };
  const applyRememberedSelection = () => {
    if (window.__alwithBiDarkenEnabled !== true) return;
    const wanted = localStorage.getItem(selectedRowKey);
    if (!wanted) return;
    for (const el of document.querySelectorAll('button, a, [role="button"]')) {
      if (rowLabel(el) !== wanted || !rowInSidebar(el)) continue;
      markSelected(el);
      return;
    }
  };
  const selectClickedRow = (event) => {
    if (window.__alwithBiDarkenEnabled !== true || !event || !(event.target instanceof Element)) return;
    const target = event.target.closest('button, a, [role="button"]');
    if (!(target instanceof HTMLElement) || !rowInSidebar(target)) return;
    const label = rowLabel(target);
    if (label.length < 2) return;
    localStorage.setItem(selectedRowKey, label);
    const previous = window.__alwithSelectedRowEl;
    if (previous && previous !== target && previous.isConnected) paintSurface(previous, false);
    window.__alwithSelectedRowEl = target;
    markSelected(target);
    setTimeout(applyRememberedSelection, 120);
    setTimeout(applyRememberedSelection, 700);
  };
  if (!window.__alwithBiSelectedRowBound) {
    window.__alwithBiSelectedRowBound = true;
    document.addEventListener('click', selectClickedRow, true);
  }
  let lastPoint = null;
  const darkenLightSurfaces = () => {
    if (window.__alwithBiDarkenEnabled !== true) return;
    const scopes = document.querySelectorAll(
      '[data-testid="stSidebar"], [data-testid="stElementToolbar"], [role="tooltip"], [data-baseweb="popover"], [data-baseweb="menu"]'
    );
    const candidates = new Set();
    for (const scope of scopes) {
      candidates.add(scope);
      for (const el of scope.querySelectorAll('button, a, [role="button"], div')) candidates.add(el);
    }
    // The active report row can live outside Streamlit's test-id sidebar (custom BI shells use a
    // plain div list). Scan only the left rail: clickable/selected nodes whose right edge is still
    // in the first 42% of the viewport. This stays cheap and never touches chart canvases.
    const leftEdge = window.innerWidth * 0.42;
    for (const el of document.querySelectorAll(
      'button, a, [role="button"], [role="option"], [role="tab"], [aria-current], [aria-selected="true"], [aria-pressed="true"], [data-selected="true"], [data-active="true"]'
    )) {
      const box = el.getBoundingClientRect();
      if (box.width >= 40 && box.height >= 18 && box.left >= 0 && box.right <= leftEdge) candidates.add(el);
    }
    // A report row is sometimes an ordinary div with no ARIA state at all. The click point survives
    // Streamlit's fragment replacement, so re-read just that point after the rerender and walk up
    // to the painted row. This is far cheaper than scanning every div in the report.
    if (lastPoint !== null) {
      let el = document.elementFromPoint(lastPoint.x, lastPoint.y);
      while (el && el !== document.body) {
        const box = el.getBoundingClientRect();
        if (box.width >= 40 && box.height >= 18 && box.height <= 160 && box.left >= 0 && box.right <= leftEdge) {
          candidates.add(el);
        }
        el = el.parentElement;
      }
    }
    for (const el of candidates) {
      const box = el.getBoundingClientRect();
      if (box.width < 40 || box.height < 18) continue;
      if (selectedOn(el)) markSelected(el);
      if (isLightSurface(getComputedStyle(el).backgroundColor)) {
        paintSurface(el, selectedOn(el));
      }
    }
  };
  // Custom report lists occasionally paint selection with a generated class and no useful ARIA
  // state, and replace the row after the initial theme pass. Sample a few columns in the left rail
  // instead of walking the whole report: a white compact row under the pointer is the selected
  // report row, so give it the same emerald treatment as a native selected control.
  const scanSidebarColumns = () => {
    if (window.__alwithBiDarkenEnabled !== true) return;
    const leftEdge = Math.min(window.innerWidth * 0.42, 560);
    const columns = [window.innerWidth * 0.1, window.innerWidth * 0.16, window.innerWidth * 0.22].filter(
      (x) => x > 0 && x < leftEdge
    );
    for (const x of columns) {
      for (let y = 60; y < window.innerHeight - 40; y += 18) {
        let el = document.elementFromPoint(x, y);
        let depth = 0;
        while (el && el !== document.body && depth < 8) {
          const box = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          if (
            box.width >= 90 &&
            box.height >= 18 &&
            box.height <= 96 &&
            box.left >= 0 &&
            box.right <= leftEdge &&
            isLightSurface(style.backgroundColor)
          ) {
            markSelected(el);
            break;
          }
          el = el.parentElement;
          depth += 1;
        }
      }
    }
  };
  // A Streamlit click often replaces the row after the click handler returns. Re-run after both
  // the immediate paint and the fragment swap; keep this scoped to the sidebar, never the page.
  const observeSidebar = () => {
    const sidebar = document.querySelector('[data-testid="stSidebar"]');
    if (!sidebar || sidebar.__alwithDarkenObserved) return;
    sidebar.__alwithDarkenObserved = true;
    new MutationObserver(() => {
      setTimeout(darkenLightSurfaces, 120);
      setTimeout(darkenLightSurfaces, 650);
    }).observe(sidebar, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-current', 'aria-selected', 'aria-pressed', 'data-selected', 'data-active', 'class', 'style']
    });
  };
  if (!window.__alwithBiDarkenBound) {
    window.__alwithBiDarkenBound = true;
    let retry = 0;
    const scheduleDarken = (event) => {
      if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        lastPoint = { x: event.clientX, y: event.clientY };
      }
      setTimeout(darkenLightSurfaces, 120);
      clearTimeout(retry);
      retry = setTimeout(darkenLightSurfaces, 700);
    };
    document.addEventListener('click', scheduleDarken, true);
    document.addEventListener('pointerdown', scheduleDarken, true);
    document.addEventListener('click', () => setTimeout(scanSidebarColumns, 900), true);
    setTimeout(darkenLightSurfaces, 600);
    setTimeout(darkenLightSurfaces, 2000);
    setTimeout(darkenLightSurfaces, 4500);
    setTimeout(darkenLightSurfaces, 8000);
    setTimeout(darkenLightSurfaces, 12000);
    setTimeout(darkenLightSurfaces, 20000);
    setTimeout(darkenLightSurfaces, 30000);
    setTimeout(scanSidebarColumns, 2500);
    setTimeout(scanSidebarColumns, 5000);
    setTimeout(scanSidebarColumns, 10000);
    setTimeout(scanSidebarColumns, 20000);
    setTimeout(scanSidebarColumns, 30000);
    setTimeout(applyRememberedSelection, 800);
    setTimeout(applyRememberedSelection, 2500);
    setTimeout(applyRememberedSelection, 8000);
    setTimeout(applyRememberedSelection, 20000);
    setTimeout(observeSidebar, 800);
    setTimeout(observeSidebar, 3500);
  }
  if (theme === 'dark') {
    // Re-applying dark after a native-mode visit must repaint rows without rebinding every
    // listener; the listeners above stay alive for the lifetime of this document.
    setTimeout(darkenLightSurfaces, 300);
    setTimeout(scanSidebarColumns, 1_000);
    setTimeout(applyRememberedSelection, 400);
    setTimeout(applyRememberedSelection, 1_200);
  }
  boot();
})();
"#;
    template.replace("__THEME__", theme).replace("__CSS__", &css).replace("__IFRAME_CSS__", &iframe_css)
}

/// Restores the third-party BI document to its own palette. The host's injected skin and all
/// inline dark-surface corrections are removed together, so turning off 自适应外观配色 leaves no
/// half-themed residue for the next BI release to fight with.
fn native_theme_script() -> String {
    r#"
(() => {
  window.__alwithBiDarkenEnabled = false;
  window.__alwithBiSkinEnabled = false;
  window.__alwithBiThemeStyleObserver?.disconnect?.();
  window.__alwithBiThemeStyleObserver = null;
  const root = document.documentElement;
  root?.removeAttribute('data-alwith-bi-theme');
  document.getElementById('alwith-bi-theme')?.remove();
  document.getElementById('alwith-bi-skin')?.remove();
  for (const el of document.querySelectorAll('[data-alwith-darkened], [data-alwith-selected]')) {
    el.removeAttribute('data-alwith-darkened');
    el.removeAttribute('data-alwith-selected');
    el.style.removeProperty('background-color');
    el.style.removeProperty('background-image');
    el.style.removeProperty('border-color');
    el.style.removeProperty('box-shadow');
    el.style.removeProperty('color');
  }
  for (const el of window.__alwithInlineSurfaces || []) {
    el.style.removeProperty('background-color');
    el.style.removeProperty('background-image');
    el.style.removeProperty('border-color');
    el.style.removeProperty('box-shadow');
    el.style.removeProperty('color');
  }
  window.__alwithInlineSurfaces?.clear?.();
  for (const frame of document.querySelectorAll('iframe')) {
    try {
      const doc = frame.contentDocument;
      if (!doc) continue;
      doc.documentElement?.removeAttribute('data-alwith-bi-theme');
      doc.getElementById('alwith-bi-theme')?.remove();
    } catch (_) {}
  }
  for (const el of document.querySelectorAll('.js-plotly-plot')) {
    const saved = el.__alwithLightLayout;
    if (saved && window.Plotly) {
      try { window.Plotly.relayout(el, saved); } catch (_) {}
    }
    delete el.__alwithLightLayout;
    delete el.__alwithTheme;
  }
})();
"#
    .to_string()
}

/// A small stylesheet so the embedded external BI site reads like the app's own surface: a clean
/// white card layout and the system font, instead of the raw Streamlit default. Injected as an
/// initialization script (runs before page scripts) and re-applied if the SPA swaps the document head.
fn inject_bi_skin() -> String {
    let css = r#"
    html, body, .stApp { background: #ffffff !important; color: #1f2937 !important; }
    .stApp { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif !important; }
    .main .block-container { max-width: 100% !important; padding: 1rem 1.25rem 4rem !important; }
    .element-container { margin-bottom: 0.5rem !important; }
    .stCard, [data-testid="stMetric"], .stMetric {
      background: #ffffff !important;
      border: 1px solid #ececec !important;
      border-radius: 12px !important;
      padding: 0.75rem 1rem !important;
      box-shadow: 0 1px 2px rgba(0,0,0,0.04) !important;
    }
    .stMetric .metric-value, .stMetricValue { font-size: 1.5rem !important; font-weight: 600 !important; }
  "#;
    let css = serde_json::to_string(css).unwrap_or_else(|_| "\"\"".into());
    let template = r#"
(() => {
  const css = __CSS__;
  const id = 'alwith-bi-skin';
  window.__alwithBiSkinEnabled = true;
  let bootTries = 0;
  const boot = () => {
    const root = document.documentElement;
    if (!root) {
      if (++bootTries < 200) setTimeout(boot, 16);
      return;
    }
    const inject = () => {
      if (window.__alwithBiSkinEnabled !== true) return;
      if (document.getElementById(id)) return;
      const style = document.createElement('style');
      style.id = id;
      style.textContent = css;
      (document.head || root).appendChild(style);
    };
    inject();
    const head = document.head;
    if (head) {
      const obs = new MutationObserver(inject);
      obs.observe(head, { childList: true });
    }
  };
  boot();
})();
"#;
    template.replace("__CSS__", &css)
}

/// Creates the window on first call, then only moves/resizes it.
#[allow(clippy::too_many_arguments)] // Tauri command arguments are the public JS binding shape.
#[tauri3_specta::command]
pub async fn online_bi_embed_mount(
    app: AppHandle, url: String, x: f64, y: f64, width: f64, height: f64, email: Option<String>, theme: Option<String>,
    visible: Option<bool>,
) -> Result<(), String> {
    let theme = remember_theme(theme.as_deref().unwrap_or("light"));
    let visible = visible.unwrap_or(true);
    BI_DESIRED_VISIBLE.store(visible, Ordering::Relaxed);
    if let Some(view) = existing(&app) {
        // The native window is a singleton shared by the full-page BI surface and a project's
        // preview. A new owner may ask for a different report at the same geometry; a mount-only
        // update would leave the previous report (or a blank document) on screen. Navigate only
        // when the host request changed, never on resize frames while BI redirects itself.
        if current_requested_url().as_deref() != Some(url.as_str()) {
            let previous_ready = current_page_ready();
            remember_page_ready(false);
            if let Err(error) = view.navigate(parsed(&url)?) {
                remember_page_ready(previous_ready);
                return Err(error.to_string());
            }
            remember_requested_url(&url);
        }
        place(&app, &view, x, y, width, height)?;
        set_view_visible(&view, visible)?;
        return Ok(());
    }
    // `parent` takes the window's webview, which is also what keeps the child glued to it.
    let main = app.get_webview_window("main").ok_or("main window is missing")?;
    let mut builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::External(parsed(&url)?))
        .title("在线 BI")
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        // `parent` is the one step that can fail, so it ends the chain.
        .parent(&main)
        .map_err(|error| error.to_string())?;
    // A Streamlit subpage navigation is a full document load. Re-apply the latest host theme on
    // every finished load so moving from the board to a report does not flash back to light.
    builder = builder.on_page_load(|view, payload| {
        let phase = match payload.event() {
            PageLoadEvent::Started => "started",
            PageLoadEvent::Finished => "finished",
        };
        let finished = payload.event() == PageLoadEvent::Finished;
        remember_page_ready(finished);
        // Never read the cookie jar from this callback. On macOS a synchronous cookie query can
        // spin the WKWebView run loop while the page is finishing, which blocks this callback and
        // leaves the host on its skeleton forever. The frontend refreshes the sign-in state through
        // the async command after the event lands.
        let url = view.url().map(|value| value.to_string()).unwrap_or_default();
        let _ = view.app_handle().emit(
            "online-bi-embed:page-load",
            OnlineBiPageLoadEvent { phase, signed_in: LAST_SIGNED_IN.load(Ordering::Relaxed), url },
        );
        if finished {
            let _ = view.eval(theme_script(&current_theme()));
            // A navigation can outlive the frontend's page-load listener (or finish while the host
            // is between renders). Re-show here from the desired state so the document never stays
            // hidden after it has finished loading.
            if BI_DESIRED_VISIBLE.load(Ordering::Relaxed) {
                order_front_without_focus(&view);
            }
        } else {
            // Keep the native window out of the way while the next document loads; the host shows
            // its skeleton until the matching `finished` event.
            let _ = view.hide();
        }
    });
    // A styling patch so the embedded external BI site reads like the app's own surface (clean white
    // cards, system font) instead of the raw Streamlit default. It is the closest we can get to the
    // plugin's look without re-rendering the third-party dashboard ourselves.
    let mut init_script = String::new();
    if theme != "native" {
        init_script.push_str(&inject_bi_skin());
        init_script.push('\n');
        init_script.push_str(&theme_script(&theme));
    } else {
        init_script.push_str(&theme_script(&theme));
    }
    if let Some(email) = email.filter(|value| value.contains('@')) {
        init_script.push_str(&format!("\n{}", prefill_login_email(&email)));
    }
    builder = builder.initialization_script(init_script);
    remember_page_ready(false);
    let view = builder.build().map_err(|error| error.to_string())?;
    remember_requested_url(&url);
    view.set_decorations(false).map_err(|error| error.to_string())?;
    view.set_resizable(false).map_err(|error| error.to_string())?;
    place(&app, &view, x, y, width, height)?;
    set_view_visible(&view, visible)?;
    Ok(())
}

/// Navigates the existing view. Never recreate it for a URL change — that is a new cookie jar.
#[tauri3_specta::command]
pub fn online_bi_embed_navigate(app: AppHandle, url: String) -> Result<(), String> {
    let Some(view) = existing(&app) else {
        return Ok(());
    };
    let previous_ready = current_page_ready();
    remember_page_ready(false);
    if let Err(error) = view.navigate(parsed(&url)?) {
        // A failed navigation leaves the previous document on screen; report it as ready again so
        // the host can drop the skeleton instead of waiting for a Finished event that never comes.
        remember_page_ready(previous_ready);
        return Err(error.to_string());
    }
    remember_requested_url(&url);
    Ok(())
}

/// The report address the native view is on right now. This is the source of truth for 「取当前地址」:
/// the page can navigate itself inside Streamlit, so the address bar in the host webview cannot
/// infer the final report URL from the URL it requested.
#[tauri3_specta::command]
pub fn online_bi_embed_current_url(app: AppHandle) -> Result<Option<String>, String> {
    Ok(existing(&app).and_then(|view| view.url().ok()).map(|url| url.to_string()))
}

/// Current page URL plus the BI sign-in state. The frontend uses this when a page-load event was
/// missed (for example when the native view was created before React attached its listener).
#[tauri3_specta::command]
pub async fn online_bi_embed_page_state(app: AppHandle) -> Result<OnlineBiPageState, String> {
    let Some(view) = existing(&app) else {
        return Ok(OnlineBiPageState { ready: false, signed_in: false, url: String::new() });
    };
    // Run the cookie query off the IPC/main-thread callback. It still has to hop back to the
    // WKWebView event loop, but a worker can wait for that without freezing the app.
    tauri::async_runtime::spawn_blocking(move || page_state(&view)).await.map_err(|error| error.to_string())
}

/// Hides the view without destroying it: the session lives in this window's cookie jar.
#[tauri3_specta::command]
pub fn online_bi_embed_set_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    BI_DESIRED_VISIBLE.store(visible, Ordering::Relaxed);
    let Some(view) = existing(&app) else {
        return Ok(());
    };
    set_view_visible(&view, visible)
}

/// Forces a compositor repaint without reloading the dashboard. Used after host clicks, when the
/// BI child may have received key/focus changes that leave a stale frame on screen.
#[tauri3_specta::command]
pub fn online_bi_embed_repaint(app: AppHandle) -> Result<(), String> {
    if let Some(view) = existing(&app) {
        repaint_native(&view);
    }
    Ok(())
}

/// Applies the host app's appearance without reloading the board or touching its cookie jar.
#[tauri3_specta::command]
pub fn online_bi_embed_set_theme(app: AppHandle, theme: String) -> Result<(), String> {
    let theme = remember_theme(&theme);
    let Some(view) = existing(&app) else {
        return Ok(());
    };
    let mut script = String::new();
    if theme != "native" {
        script.push_str(&inject_bi_skin());
        script.push('\n');
    }
    script.push_str(&theme_script(&theme));
    view.eval(script).map_err(|error| error.to_string())
}

/// Collapses the BI's own navigation sidebar when a host tab is opened.
///
/// Streamlit exposes a native collapse button and persists the choice under `stSidebarCollapsed-`.
/// Clicking the button is what leaves the reader a visible expand control; writing the storage key
/// as well keeps the rule effective when the tab change triggers a full Streamlit document load and
/// the button is not mounted yet. The reader can expand it again at any time; this command only
/// runs on an explicit tab open, never on every render.
fn sidebar_script(collapsed: bool) -> String {
    let collapsed = if collapsed { "true" } else { "false" };
    format!(
        r#"
(() => {{
  const collapsed = {collapsed};
  try {{
    localStorage.setItem('stSidebarCollapsed-', String(collapsed));
    for (let i = 0; i < localStorage.length; i++) {{
      const key = localStorage.key(i);
      if (key && key.startsWith('stSidebarCollapsed')) localStorage.setItem(key, String(collapsed));
    }}
  }} catch (_) {{}}
  let tries = 0;
  const apply = () => {{
    const selector = collapsed
      ? '[data-testid="stSidebarCollapseButton"] button, button[aria-label="Collapse sidebar"]'
      : '[data-testid="stExpandSidebarButton"], button[aria-label="Expand sidebar"]';
    const button = document.querySelector(selector);
    if (button) {{
      button.click();
      return;
    }}
    if (++tries < 40) setTimeout(apply, 150);
  }};
  apply();
}})();
"#
    )
}

/// Expands or collapses the BI's own navigation sidebar. The host uses `false` on the first load
/// (so a persisted collapse from a previous tab does not hide the whole navigation) and `true`
/// only when a saved tab is opened. The reader also gets an explicit host button for this.
#[tauri3_specta::command]
pub fn online_bi_embed_set_sidebar(app: AppHandle, collapsed: bool) -> Result<(), String> {
    let Some(view) = existing(&app) else {
        return Ok(());
    };
    view.eval(sidebar_script(collapsed)).map_err(|error| error.to_string())
}

/// Backwards-compatible alias used by older frontends.
#[tauri3_specta::command]
pub fn online_bi_embed_collapse_sidebar(app: AppHandle) -> Result<(), String> {
    online_bi_embed_set_sidebar(app, true)
}

/// Drops the view when the preview leaves the BI surface.
#[tauri3_specta::command]
pub fn online_bi_embed_close(app: AppHandle) -> Result<(), String> {
    BI_DESIRED_VISIBLE.store(false, Ordering::Relaxed);
    remember_page_ready(false);
    if let Ok(mut requested) = requested_url_state().lock() {
        *requested = None;
    }
    if let Some(view) = existing(&app) {
        view.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{is_auth_cookie, normalized_theme, theme_script};

    #[test]
    fn sso_and_password_sessions_both_count_as_signed_in() {
        assert!(is_auth_cookie("bi_password_session", "session"));
        assert!(is_auth_cookie("__Host-bi-sso-handoff", "handoff"));
        assert!(is_auth_cookie("KEYCLOAK_SESSION", "sso"));
        assert!(!is_auth_cookie("bi_device_id", "device"));
        assert!(!is_auth_cookie("__Host-bi-sso-handoff", ""));
    }

    #[test]
    fn theme_script_normalizes_the_theme_and_embeds_the_stylesheet() {
        assert_eq!(normalized_theme("dark"), "dark");
        assert_eq!(normalized_theme("light"), "light");
        assert_eq!(normalized_theme("native"), "native");
        assert_eq!(normalized_theme("system"), "light");

        let dark = theme_script("dark");
        assert!(dark.contains("const theme = \"dark\";"));
        assert!(dark.contains("data-alwith-bi-theme"));
        assert!(dark.contains("#1f1f1f"));
        assert!(dark.contains("themeFrames"));
        assert!(dark.contains("table, thead, tbody, tr, th, td"));
        assert!(dark.contains("stPlotlyChart"));
        assert!(dark.contains("invert(0.88) hue-rotate(180deg)"));
        assert!(dark.contains("aria-pressed"));
        assert!(dark.contains("data-alwith-selected"));
        assert!(dark.contains("__alwithBiThemeLoadBound"));
        assert!(dark.contains("__alwithBiThemeFrame"));
        assert!(dark.contains("__alwithBiDarkenEnabled"));

        let light = theme_script("system");
        assert!(light.contains("const theme = \"light\";"));

        let native = theme_script("native");
        assert!(native.contains("__alwithBiSkinEnabled = false"));
        assert!(native.contains("alwith-bi-skin"));
        assert!(native.contains("removeAttribute('data-alwith-bi-theme')"));
        assert!(!native.contains("const theme = \"dark\";"));
    }
}
