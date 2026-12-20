export type SitePageId =
  | 'overview'
  | 'philosophy'
  | 'downloads'
  | 'docs'
  | 'architecture';

export interface DownloadArtifactMeta {
  id: string;
  filename: string;
  label: string;
  available: boolean;
  sizeBytes: number;
  sha256: string | null;
  updatedAt: string | null;
  downloadUrl: string;
}

export interface PublicReleaseMeta {
  sourceMode: 'git-remote' | 'local-workspace';
  commitSha: string | null;
  shortSha: string | null;
  ref: string | null;
  repoUrl: string | null;
  builtAt: string | null;
  dependencies?: Record<string, string>;
}

export interface PublicDownloadsPayload {
  artifacts: DownloadArtifactMeta[];
  release?: PublicReleaseMeta | null;
  stats: {
    mcpCount: number;
    pluginCount: number;
    modelCount: number;
    builtinToolCount: number;
  };
}

export interface ComputeBackendSpec {
  id: 'auto' | 'vulkan' | 'cuda' | 'rocm' | 'sycl' | 'metal' | 'cpu';
  name: string;
  shortLabel: string;
  flag: string;
  cmakeFlags: string;
  hardware: string;
  notes: string;
}

export interface DocTabItem {
  id: string;
  label: string;
  meta: string;
  summary: string;
  filename: string;
  language: string;
  code: string;
  notes?: string[];
}

export interface DocBlock {
  type: 'paragraph' | 'heading' | 'code' | 'list' | 'table' | 'tabs';
  text?: string;
  title?: string;
  language?: string;
  filename?: string;
  items?: string[];
  headers?: string[];
  rows?: string[][];
  tabs?: DocTabItem[];
}

export interface DocChapter {
  id: string;
  index: string;
  title: string;
  summary: string;
  readTime: string;
  blocks: DocBlock[];
}
