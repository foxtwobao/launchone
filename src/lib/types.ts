export type Mode = "tokenone" | "official";
export type OpenOutcome = "opened" | "already_running" | "restart_required";
export type InstallOutcome = "installed" | "codex_windows_download" | "claude_windows_download";

export interface AppManifest {
  id: string;
  name: string;
  description: string;
  command: string;
  icon: string;
  supportsOfficial: boolean;
  platforms: string[];
}

export interface AppStatus {
  manifest: AppManifest;
  installed: boolean;
  tokenoneSupported: boolean;
  restartRequired: boolean;
  version: string | null;
  mode: Mode | null;
  canRestore: boolean;
  supported: boolean;
  error: string | null;
  credentialAccount: "current" | "other" | "unknown" | null;
}

export interface Account { id: string; name: string }
export interface Snapshot {
  apps: AppStatus[];
  account: Account | null;
  loginReady: boolean;
  tokenoneReady: boolean;
  tokenonePortalReady: boolean;
  desktop: boolean;
}

export interface Progress { appId: string; stage: string; message: string }
export interface UpdateInfo { version: string; notes: string | null; date: string | null }

export interface Bridge {
  snapshot(): Promise<Snapshot>;
  login(): Promise<Account>;
  cancelLogin(): Promise<void>;
  logout(): Promise<void>;
  openTokenonePortal(): Promise<void>;
  enable(appId: string): Promise<void>;
  official(appId: string): Promise<void>;
  restore(appId: string): Promise<void>;
  open(appId: string): Promise<OpenOutcome>;
  reopen(appId: string): Promise<void>;
  install(appId: string): Promise<InstallOutcome>;
  defaults(): Promise<{ appId: string; message: string; action?: import("./failure").RecoveryAction | null }[]>;
  checkUpdate(): Promise<UpdateInfo | null>;
  installUpdate(): Promise<void>;
  subscribe(callback: (progress: Progress) => void): Promise<() => void>;
}
