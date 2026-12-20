export type StorePackageKind = 'plugin' | 'mcp' | 'tool' | 'persona';

export type StoreRiskLevel = 'low' | 'medium' | 'high';

export type StoreTrustTier = 'official' | 'verified' | 'community';

export interface StorePackagePermissions {
  network?: string[];
  env?: string[];
  filesystem?: 'none' | 'read' | 'write';
  shell?: boolean;
}

export interface StorePackageFileSpec {
  /** Relative path within the package target directory (no '..' or leading '/') */
  path: string;
  /** Optional inline UTF-8 content (for small plugins/tools/personas in static registries) */
  content?: string;
  /** Optional direct HTTPS/HTTP download URL for this file */
  downloadUrl?: string;
  /** Optional SHA-256 hex digest of this individual file */
  sha256?: string;
}

export interface StoreMcpConfigSpec {
  type: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
}

export interface StorePackageManifest {
  id: string;
  kind: StorePackageKind;
  name: string;
  version: string;
  author: string;
  license: string;
  description: string;
  tags: string[];
  minLlameroVersion?: string;
  runtime?: 'node' | 'python3' | 'bash' | 'markdown' | 'json' | 'remote';
  entrypoint?: string;
  permissions?: StorePackagePermissions;
  /** URL to a .zip archive containing the package files */
  archiveUrl?: string;
  /** Expected SHA-256 hex digest of the archive (or concatenated files if inline) */
  sha256?: string;
  /** Inline or per-file specs (alternative to archiveUrl for lightweight community entries) */
  files?: StorePackageFileSpec[];
  /** MCP server registration template when kind === 'mcp' */
  mcpConfig?: StoreMcpConfigSpec;
  /** Persona definition template when kind === 'persona' */
  personaConfig?: {
    name: string;
    role?: string;
    description: string;
    systemPrompt: string;
    recommendedSkills?: string[];
    defaultMode?: 'build' | 'plan';
  };
  sourceUrl?: string;
  homepage?: string;
  verified?: boolean;
  trustTier?: StoreTrustTier;
}

export interface StoreRegistryConfig {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  official?: boolean;
}

export interface StoreRegistryIndex {
  schemaVersion: number;
  name: string;
  updatedAt: string;
  packages: StorePackageManifest[];
}

export interface StoreInstalledRecord {
  id: string;
  kind: StorePackageKind;
  name: string;
  version: string;
  registryId: string;
  installedAt: number;
  updatedAt: number;
  targetPath: string;
  installedFiles: string[];
  sha256?: string;
  license: string;
  author: string;
}

export interface StoreCatalogEntry extends StorePackageManifest {
  registryId: string;
  registryName: string;
  installed: boolean;
  installedVersion: string | null;
  updateAvailable: boolean;
}

export interface StoreSecurityFinding {
  severity: StoreRiskLevel;
  category: 'shell' | 'network' | 'filesystem' | 'env' | 'obfuscation' | 'integrity' | 'path';
  file: string;
  line?: number;
  message: string;
  snippet?: string;
}

export interface StoreSecurityAuditReport {
  packageId: string;
  version: string;
  kind: StorePackageKind;
  riskLevel: StoreRiskLevel;
  sha256Verified: boolean;
  computedSha256: string;
  targetPath: string;
  files: Array<{ path: string; bytes: number }>;
  findings: StoreSecurityFinding[];
  permissions: StorePackagePermissions;
  blocked: boolean;
  blockReason?: string;
}

export interface StoreCatalogSnapshot {
  registries: StoreRegistryConfig[];
  packages: StoreCatalogEntry[];
  installed: StoreInstalledRecord[];
  lastFetchedAt: number | null;
  offlineFallback: boolean;
  registryErrors: Array<{ registryId: string; error: string }>;
}

export interface StoreInspectResponse {
  manifest: StorePackageManifest;
  registryId: string;
  audit: StoreSecurityAuditReport;
  stagingId: string;
}

export interface StoreInstallRequest {
  packageId: string;
  registryId?: string;
  stagingId?: string;
  enableMcpImmediately?: boolean;
}
