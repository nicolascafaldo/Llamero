export interface LlamadDesktopBridge {
  isDesktop: boolean;
  platform: string;
  pickDirectory: (defaultPath?: string) => Promise<string | null>;
  openPath?: (targetPath: string) => Promise<boolean>;
  openExternal?: (url: string) => Promise<boolean>;
  relaunchApp?: () => Promise<boolean>;
}

declare global {
  interface Window {
    llamadDesktop?: LlamadDesktopBridge;
  }
}
