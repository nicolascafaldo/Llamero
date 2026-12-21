import fs from 'node:fs';
import path from 'node:path';
import type { DaemonConfig, GgufSecurityReport, LocalGgufFile } from '../shared/types.ts';
import { detectModelCapabilities } from '../shared/modelCapabilities.ts';
import { estimateVramGb, extractQuantization } from './hfService.ts';
import { getCachedGgufScan, readGgufCapabilityHints, scanGgufFile } from './ggufSecurityScanner.ts';

const MAX_SCAN_DEPTH = 3;
const MAX_FILES = 200;

function suggestLocalAlias(filename: string): string {
  const withoutExt = filename.replace(/\.gguf$/i, '');
  const cleaned = withoutExt
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase()
    .slice(0, 64);
  return /^[a-zA-Z0-9]/.test(cleaned) ? cleaned : `local-${cleaned}`;
}

export function scanLocalGgufFiles(config: DaemonConfig): {
  modelsDir: string;
  resolvedDir: string;
  exists: boolean;
  files: LocalGgufFile[];
} {
  const configuredDir = config.modelsDir || './models';
  const resolvedDir = path.resolve(process.cwd(), configuredDir);

  if (!fs.existsSync(resolvedDir)) {
    return {
      modelsDir: configuredDir,
      resolvedDir,
      exists: false,
      files: [],
    };
  }

  let realBaseDir: string;
  try {
    realBaseDir = fs.realpathSync(resolvedDir);
  } catch {
    return {
      modelsDir: configuredDir,
      resolvedDir,
      exists: false,
      files: [],
    };
  }

  // Map normalized paths to registered aliases so user immediately sees which files are already configured
  const aliasByPath = new Map<string, string[]>();
  const aliasByFilename = new Map<string, string[]>();
  for (const model of Object.values(config.models)) {
    if (model.ggufPath) {
      const abs = path.resolve(process.cwd(), model.ggufPath);
      const list = aliasByPath.get(abs) || [];
      list.push(model.alias);
      aliasByPath.set(abs, list);

      const base = path.basename(model.ggufPath).toLowerCase();
      const fnList = aliasByFilename.get(base) || [];
      fnList.push(model.alias);
      aliasByFilename.set(base, fnList);
    }
  }

  const found: LocalGgufFile[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > MAX_SCAN_DEPTH || found.length >= MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (found.length >= MAX_FILES) break;
      if (entry.isSymbolicLink()) continue; // skip symlinks to avoid traversal/loops

      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.gguf')) {
        try {
          const realFile = fs.realpathSync(fullPath);
          if (!realFile.startsWith(realBaseDir + path.sep)) continue;
          const stat = fs.statSync(fullPath);
          const relToCwd = path.relative(process.cwd(), fullPath);
          const relativePath =
            !relToCwd.startsWith('..') && !path.isAbsolute(relToCwd)
              ? `./${relToCwd.split(path.sep).join('/')}`
              : fullPath;

          const matched = new Set<string>([
            ...(aliasByPath.get(fullPath) || []),
            ...(aliasByFilename.get(entry.name.toLowerCase()) || []),
          ]);

          let securityScan: GgufSecurityReport | undefined;
          try {
            if (config.ggufSecurityScan) {
              securityScan = scanGgufFile(fullPath, { displayPath: relativePath });
            } else {
              securityScan = getCachedGgufScan(fullPath) ?? undefined;
            }
          } catch {
            // Keep file entry even if passive scan could not open file
          }

          const hints = readGgufCapabilityHints(fullPath);
          const suggestedAlias = suggestLocalAlias(entry.name);
          const detectedCaps = detectModelCapabilities({
            alias: suggestedAlias,
            filename: entry.name,
            ggufPath: relativePath,
            architecture: hints?.architecture ?? securityScan?.architecture ?? null,
            modelName: hints?.modelName ?? null,
            chatTemplate: hints?.chatTemplate ?? null,
            hasVisionEncoder: hints?.hasVisionEncoder ?? false,
          });

          found.push({
            filename: entry.name,
            relativePath,
            absolutePath: fullPath,
            sizeBytes: stat.size,
            quant: entry.name.toLowerCase().includes('mmproj')
              ? 'MMPROJ'
              : extractQuantization(entry.name),
            estimatedVramGb: estimateVramGb(stat.size),
            suggestedAlias,
            registeredAliases: Array.from(matched),
            modifiedAt: stat.mtimeMs,
            detectedArchitecture: hints?.architecture ?? securityScan?.architecture ?? null,
            detectedCapabilities: detectedCaps.capabilities,
            securityScan,
          });
        } catch {
          // ignore unreadable file
        }
      }
    }
  };

  walk(resolvedDir, 0);
  found.sort((a, b) => b.modifiedAt - a.modifiedAt);

  return {
    modelsDir: configuredDir,
    resolvedDir,
    exists: true,
    files: found,
  };
}
