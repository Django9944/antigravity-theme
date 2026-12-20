// Ambient type declarations for build-time macro constants, host Electron bridges,
// and main-process closure bindings checked via `tsconfig.runtime.json`.

declare const __THEME_PACK_VERSION__: string;
declare const __THEME_PACK_REPO__: string;
declare const __CSS_DICT_JSON__: readonly string[];
declare const __BASE_CSS__: string;
declare const __DARK_DELTA_CSS__: string;
declare const __SHARED_TOKENS_JSON__: {
  readonly all?: Record<string, string>;
  readonly light?: Record<string, string>;
  readonly dark?: Record<string, string>;
};
declare const __TOKEN_KEYS_JSON__: readonly string[];
declare const __THEMES_JSON__: ReadonlyArray<{
  id: string;
  variantIdLight?: string;
  variantIdDark?: string;
  name: string;
  nameDark?: string;
  nameEn?: string;
  nameEnDark?: string;
  titlebarColor?: string;
  titlebarColorDark?: string;
  symbolColor?: string;
  symbolColorDark?: string;
  icon?: string;
  t?: readonly string[];
  td?: readonly string[];
  tokens?: Record<string, string>;
  tokensDark?: Record<string, string>;
  _varsLight?: string;
  _varsDark?: string;
}>;

interface AntigravityWcvBrowserBridge {
  setThemeColor?: (hex: string, ...rest: unknown[]) => unknown;
  __antigravitySurfaceColorGuardInstalled?: boolean;
  __antigravityOriginalSetThemeColor?: (hex: string, ...rest: unknown[]) => unknown;
}

interface AntigravityElectronNativeBridge {
  setTitleBarOverlay?: (overlay: { color: string; symbolColor: string; height: number }) => unknown;
  wcvBrowser?: AntigravityWcvBrowserBridge;
  __antigravityTitleBarGuardInstalled?: boolean;
  __antigravityOriginalSetTitleBarOverlay?: (...args: unknown[]) => unknown;
}

interface AntigravityNativeStorageBridge {
  getItems?: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  updateItems?: (patch: Record<string, unknown>) => Promise<unknown> | unknown;
}

interface Window {
  __antigravityThemeEngine?: {
    version: string;
    dispose: () => void;
    setTheme: (id: string) => boolean;
    getAppearance: () => { followSystemColorScheme: boolean; glassIntensity: string };
    setAppearance: (patch: Record<string, unknown>) => boolean;
    health: Record<string, unknown> | null;
    selectors: readonly unknown[];
    classifyMode: (matched: number, total: number) => string;
  };
  __antigravityThemeEngineLoaded?: boolean;
  __antigravityThemeAutoHealAlert?: { code?: string; host?: string } | null;
  __antigravityThemeUpdateChecked?: boolean;
  __AGT_TEST_HOST_SELECTORS__?: ReadonlyArray<{ id?: string; selector?: string; kind?: string; fragile?: boolean }>;
  electronNative?: AntigravityElectronNativeBridge;
  nativeStorage?: AntigravityNativeStorageBridge;
}

interface Navigator {
  readonly userAgentData?: {
    readonly platform?: string;
  };
}

// Host main-process closure bindings available inside `core/hook-body.js`
declare const electron_1:
  | {
      readonly app?: {
        getPath?: (name: string) => string;
        getVersion?: () => string;
      };
      readonly dialog?: {
        showMessageBox?: (browserWindow: unknown, options: Record<string, unknown>) => Promise<unknown> | undefined;
      };
    }
  | undefined;
declare const win: {
  isDestroyed?: () => boolean;
  webContents: {
    isDestroyed?: () => boolean;
    on: (
      event: string,
      listener: (
        ev?: { isMainFrame?: boolean; isInPlace?: boolean },
        url?: string,
        inPlace?: boolean,
        isMain?: boolean,
      ) => void,
    ) => void;
    insertCSS: (css: string) => Promise<string>;
    removeInsertedCSS?: (key: string) => Promise<void>;
    executeJavaScript: (code: string, userGesture?: boolean) => Promise<Record<string, unknown> | undefined>;
  };
};
