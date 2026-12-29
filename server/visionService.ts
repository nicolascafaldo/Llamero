import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAppPath } from './appRoot.ts';
import { findBinaryInPath, getEnrichedEnv } from './hostEnvironment.ts';
import { resolveWorkspacePath } from './workspaceService.ts';

export const UPLOAD_REF_PREFIX = '@upload/';
export const MAX_UPLOAD_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20 MB per uploaded attachment
export const MAX_TEXT_ATTACHMENT_BYTES = 2 * 1024 * 1024; // 2 MB cap for inline text attachments

export const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

const MAX_VISION_LONG_EDGE = 1536;
const TARGET_COMPRESS_BYTES = 1_100_000; // ~1.1 MB raw -> ~1.45 MB base64
const HARD_MAX_RAW_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB safety cap before downscale
const FALLBACK_MAX_UNRESIZED_BYTES = 6 * 1024 * 1024; // 6 MB cap if no host resizer is installed

export interface LoadedVisionImage {
  relativePath: string;
  absolutePath: string;
  mimeType: string;
  dataUrl: string;
  width: number | null;
  height: number | null;
  originalWidth: number | null;
  originalHeight: number | null;
  originalBytes: number;
  encodedBytes: number;
  resized: boolean;
  estimatedTokens: number;
}

export function isImageFilePath(filePath: string): boolean {
  const ext = path.extname(filePath.trim().toLowerCase());
  return Object.prototype.hasOwnProperty.call(IMAGE_MIME_BY_EXT, ext);
}

export function getImageMimeType(filePath: string): string | null {
  const ext = path.extname(filePath.trim().toLowerCase());
  return IMAGE_MIME_BY_EXT[ext] || null;
}

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
};

export function getAttachmentsRootDir(): string {
  return resolveAppPath('.llamad', 'attachments');
}

export function isUploadedAttachmentRef(ref: string): boolean {
  return typeof ref === 'string' && ref.startsWith(UPLOAD_REF_PREFIX);
}

function sanitizeSessionDirName(sessionId: string): string {
  const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  if (!safe) {
    throw new Error('Invalid session ID for attachment storage.');
  }
  return safe;
}

function sanitizeUploadFileName(rawName: string, mimeType?: string): string {
  const base = path.basename(String(rawName || '').trim()) || 'attachment';
  const rawExt = path.extname(base).toLowerCase().replace(/[^a-z0-9.]/g, '');
  const stemRaw = path.basename(base, path.extname(base));
  const cleanStem =
    stemRaw
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 72) || 'attachment';
  const fallbackExt = mimeType ? EXT_BY_MIME[mimeType.toLowerCase().split(';')[0].trim()] || '' : '';
  const ext = rawExt && rawExt.length <= 12 ? rawExt : fallbackExt;
  return `${cleanStem}${ext}`;
}

export function formatAttachmentDisplayName(ref: string): string {
  if (!isUploadedAttachmentRef(ref)) return ref;
  const parts = ref.slice(UPLOAD_REF_PREFIX.length).split('/');
  const filename = parts[parts.length - 1] || ref;
  return filename.replace(/^\d{10,}-[a-f0-9]{4,8}-/i, '');
}

/**
 * Persists a user-dropped, picked, or pasted file into Llamero's `.llamad/attachments/<sessionId>/`
 * directory so external photos/files never pollute the user's git workspace.
 */
export function saveSessionAttachment(
  sessionId: string,
  originalName: string,
  buffer: Buffer,
  mimeType?: string
): {
  ref: string;
  displayName: string;
  absolutePath: string;
  sizeBytes: number;
  isImage: boolean;
} {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error(`Attachment "${originalName}" is empty (0 bytes).`);
  }
  if (buffer.length > MAX_UPLOAD_ATTACHMENT_BYTES) {
    throw new Error(
      `Attachment "${originalName}" is ${(buffer.length / (1024 * 1024)).toFixed(1)} MB (exceeds 20 MB limit).`
    );
  }
  const safeSession = sanitizeSessionDirName(sessionId);
  const cleanName = sanitizeUploadFileName(originalName, mimeType);
  const uniqueName = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${cleanName}`;

  const rootDir = path.resolve(getAttachmentsRootDir());
  const sessionDir = path.resolve(rootDir, safeSession);
  if (!sessionDir.startsWith(rootDir + path.sep)) {
    throw new Error('Invalid attachment storage path.');
  }
  fs.mkdirSync(sessionDir, { recursive: true });

  const destPath = path.resolve(sessionDir, uniqueName);
  if (!destPath.startsWith(sessionDir + path.sep)) {
    throw new Error('Invalid attachment filename.');
  }
  fs.writeFileSync(destPath, buffer);

  const ref = `${UPLOAD_REF_PREFIX}${safeSession}/${uniqueName}`;
  return {
    ref,
    displayName: cleanName,
    absolutePath: destPath,
    sizeBytes: buffer.length,
    isImage: isImageFilePath(cleanName),
  };
}

export function deleteSessionAttachments(sessionId: string): void {
  try {
    const safeSession = sanitizeSessionDirName(sessionId);
    const rootDir = path.resolve(getAttachmentsRootDir());
    const sessionDir = path.resolve(rootDir, safeSession);
    if (!sessionDir.startsWith(rootDir + path.sep)) return;
    if (fs.existsSync(sessionDir)) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }
  } catch {
    // non-fatal cleanup
  }
}

/**
 * Resolves either an uploaded session attachment (`@upload/<sessionId>/<file>`) strictly
 * confined inside `.llamad/attachments/`, or a workspace-relative path strictly confined
 * inside `workspacePath`.
 */
export function resolveAttachmentPath(
  workspacePath: string,
  targetPath: string,
  allowOutsideWorkspace = false
): { absolutePath: string; relativePath: string; isUploaded: boolean } {
  if (isUploadedAttachmentRef(targetPath)) {
    const sub = targetPath.slice(UPLOAD_REF_PREFIX.length);
    if (!sub || sub.includes('\0')) {
      throw new Error('Invalid uploaded attachment reference.');
    }
    const rootDir = path.resolve(getAttachmentsRootDir());
    const candidate = path.resolve(rootDir, sub);
    if (!candidate.startsWith(rootDir + path.sep)) {
      throw new Error(`Attachment path escapes storage boundary: ${targetPath}`);
    }
    if (!fs.existsSync(candidate)) {
      throw new Error(`Uploaded attachment not found: ${formatAttachmentDisplayName(targetPath)}`);
    }
    const realRoot = fs.existsSync(rootDir) ? fs.realpathSync(rootDir) : rootDir;
    const realCandidate = fs.realpathSync(candidate);
    if (!realCandidate.startsWith(realRoot + path.sep)) {
      throw new Error(`Attachment symlink escapes storage boundary: ${targetPath}`);
    }
    return {
      absolutePath: realCandidate,
      relativePath: targetPath,
      isUploaded: true,
    };
  }
  const resolved = resolveWorkspacePath(workspacePath, targetPath, {
    allowNewFile: false,
    allowOutsideWorkspace: Boolean(allowOutsideWorkspace),
  });
  return {
    absolutePath: resolved.absolutePath,
    relativePath: resolved.relativePath,
    isUploaded: false,
  };
}

/**
 * Safely reads a text/code attachment (either `@upload/...` or confined workspace file),
 * supporting optional 1-based line ranges.
 */
export function readAttachmentTextFile(
  workspacePath: string,
  targetPath: string,
  opts?: { startLine?: number; endLine?: number }
): { relativePath: string; content: string; lineCount: number; startLine: number; endLine: number } {
  const { absolutePath, relativePath } = resolveAttachmentPath(workspacePath, targetPath);
  const stat = fs.statSync(absolutePath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${relativePath}`);
  }
  if (stat.size > MAX_TEXT_ATTACHMENT_BYTES) {
    throw new Error(`File "${formatAttachmentDisplayName(relativePath)}" is larger than 2 MB.`);
  }
  const buf = fs.readFileSync(absolutePath);
  // Reject binary files containing NUL bytes in the leading chunk
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  if (sample.includes(0)) {
    throw new Error(
      `File "${formatAttachmentDisplayName(relativePath)}" appears to be binary (not plain UTF-8 text).`
    );
  }
  const raw = buf.toString('utf8');
  const lines = raw.split('\n');
  const total = lines.length;
  const start = Math.max(1, Math.min(total, opts?.startLine ?? 1));
  const end = Math.max(start, Math.min(total, opts?.endLine ?? total));
  const sliced = lines.slice(start - 1, end).join('\n');
  return {
    relativePath,
    content: sliced,
    lineCount: total,
    startLine: start,
    endLine: end,
  };
}

/**
 * Pure-JS image dimension reader supporting PNG, JPEG, GIF, WebP, and BMP headers.
 * Zero external dependencies so it works identically in dev and standalone bundles.
 */
export function readImageDimensions(
  buf: Buffer,
  extOrMime?: string
): { width: number; height: number } | null {
  if (!buf || buf.length < 12) return null;

  // PNG: 8-byte signature + IHDR chunk (width @ 16, height @ 20)
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }

  // GIF: "GIF87a" or "GIF89a" (width @ 6 LE, height @ 8 LE)
  if (
    buf.length >= 10 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46
  ) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) return { width, height };
  }

  // BMP: "BM" (width @ 18 LE, height @ 22 LE signed)
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) {
    const width = Math.abs(buf.readInt32LE(18));
    const height = Math.abs(buf.readInt32LE(22));
    if (width > 0 && height > 0) return { width, height };
  }

  // WebP: "RIFF"...."WEBP"
  if (
    buf.length >= 30 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buf.length >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === 'VP8 ' && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === 'VP8L' && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height };
    }
  }

  // JPEG: 0xFF 0xD8 start of image, scan markers until SOF0..SOF3/SOF5..SOF7/SOF9..SOF11/SOF13..SOF15
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < buf.length && buf[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= buf.length) break;
      const marker = buf[offset];
      offset += 1;
      // Standalone markers without length
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 < buf.length) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        if (width > 0 && height > 0) return { width, height };
      }
      offset += segLen;
    }
  }

  void extOrMime;
  return null;
}

/**
 * Estimates multimodal vision token cost for an image of given dimensions.
 * Mirrors Qwen-VL / Gemma 3/4 / Mistral / OpenAI tile-based budgets (~28x28 patches)
 * so base64 payloads never falsely blow up context estimators.
 */
export function estimateVisionImageTokens(
  width?: number | null,
  height?: number | null
): number {
  if (
    typeof width === 'number' &&
    typeof height === 'number' &&
    width > 0 &&
    height > 0
  ) {
    const patches = Math.ceil((width * height) / (28 * 28));
    return Math.max(256, Math.min(2048, patches + 64));
  }
  return 768;
}

function tryDownscaleImageOnHost(
  inputPath: string,
  maxLongEdge: number
): { buffer: Buffer; mimeType: string } | null {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamero-img-'));
  const outPath = path.join(tmpDir, 'resized.jpg');
  const env = getEnrichedEnv();

  try {
    // 1. Python + Pillow (handles EXIF auto-orientation on phone JPEGs cleanly)
    const pyBin = findBinaryInPath('python3') || findBinaryInPath('python');
    if (pyBin) {
      const pyScript = [
        'import sys',
        'from PIL import Image, ImageOps',
        'src, dst, max_dim = sys.argv[1], sys.argv[2], int(sys.argv[3])',
        'with Image.open(src) as im:',
        '    im = ImageOps.exif_transpose(im)',
        '    if im.mode not in ("RGB", "L"):',
        '        im = im.convert("RGB")',
        '    im.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS if hasattr(Image, "Resampling") else Image.LANCZOS)',
        '    im.save(dst, format="JPEG", quality=86, optimize=True)',
      ].join('\n');
      const r = spawnSync(pyBin, ['-c', pyScript, inputPath, outPath, String(maxLongEdge)], {
        timeout: 8000,
        encoding: 'utf8',
        shell: false,
        env,
      });
      if (r.status === 0 && fs.existsSync(outPath)) {
        const outBuf = fs.readFileSync(outPath);
        if (outBuf.length > 0) return { buffer: outBuf, mimeType: 'image/jpeg' };
      }
    }

    // 2. ImageMagick (`magick` or `convert`)
    const magickBin = findBinaryInPath('magick') || findBinaryInPath('convert');
    if (magickBin) {
      const r = spawnSync(
        magickBin,
        [
          inputPath,
          '-auto-orient',
          '-resize',
          `${maxLongEdge}x${maxLongEdge}>`,
          '-strip',
          '-quality',
          '86',
          outPath,
        ],
        { timeout: 8000, encoding: 'utf8', shell: false, env }
      );
      if (r.status === 0 && fs.existsSync(outPath)) {
        const outBuf = fs.readFileSync(outPath);
        if (outBuf.length > 0) return { buffer: outBuf, mimeType: 'image/jpeg' };
      }
    }

    // 3. macOS `sips`
    if (process.platform === 'darwin') {
      const sipsBin = findBinaryInPath('sips');
      if (sipsBin) {
        const r = spawnSync(
          sipsBin,
          [
            '-Z',
            String(maxLongEdge),
            '-s',
            'format',
            'jpeg',
            '-s',
            'formatOptions',
            '86',
            inputPath,
            '--out',
            outPath,
          ],
          { timeout: 8000, encoding: 'utf8', shell: false, env }
        );
        if (r.status === 0 && fs.existsSync(outPath)) {
          const outBuf = fs.readFileSync(outPath);
          if (outBuf.length > 0) return { buffer: outBuf, mimeType: 'image/jpeg' };
        }
      }
    }

    // 4. ffmpeg fallback
    const ffmpegBin = findBinaryInPath('ffmpeg');
    if (ffmpegBin) {
      const r = spawnSync(
        ffmpegBin,
        [
          '-y',
          '-v',
          'error',
          '-i',
          inputPath,
          '-vf',
          `scale='min(${maxLongEdge},iw)':'min(${maxLongEdge},ih)':force_original_aspect_ratio=decrease`,
          '-frames:v',
          '1',
          '-q:v',
          '4',
          outPath,
        ],
        { timeout: 8000, encoding: 'utf8', shell: false, env }
      );
      if (r.status === 0 && fs.existsSync(outPath)) {
        const outBuf = fs.readFileSync(outPath);
        if (outBuf.length > 0) return { buffer: outBuf, mimeType: 'image/jpeg' };
      }
    }
  } catch {
    // ignore tool invocation errors and fall back to original image if within size limits
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }

  return null;
}

/**
 * Safely loads a workspace image file, downscales large photos for fast VLM prefill,
 * and returns a base64 `data:image/...` URL ready for OpenAI/llama-server multimodal messages.
 */
export function loadWorkspaceImageForVision(
  workspacePath: string,
  targetPath: string,
  options?: { maxLongEdge?: number; allowOutsideWorkspace?: boolean }
): LoadedVisionImage {
  const { absolutePath, relativePath } = resolveAttachmentPath(
    workspacePath,
    targetPath,
    options?.allowOutsideWorkspace
  );
  const stat = fs.statSync(absolutePath);
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${relativePath}`);
  }
  const mimeType = getImageMimeType(absolutePath);
  if (!mimeType) {
    throw new Error(
      `Unsupported image format for "${relativePath}". Supported formats: .jpg, .jpeg, .png, .webp, .gif, .bmp.`
    );
  }
  if (stat.size === 0) {
    throw new Error(`Image file "${relativePath}" is empty (0 bytes).`);
  }
  if (stat.size > HARD_MAX_RAW_IMAGE_BYTES) {
    throw new Error(
      `Image file "${relativePath}" is ${(stat.size / (1024 * 1024)).toFixed(1)} MB (exceeds 25 MB limit).`
    );
  }

  const rawBuf = fs.readFileSync(absolutePath);
  const origDims = readImageDimensions(rawBuf, mimeType);
  const maxLongEdge = Math.max(512, Math.min(2048, options?.maxLongEdge ?? MAX_VISION_LONG_EDGE));

  const needsDownscale =
    mimeType === 'image/bmp' ||
    stat.size > TARGET_COMPRESS_BYTES ||
    (origDims !== null && (origDims.width > maxLongEdge || origDims.height > maxLongEdge));

  let finalBuf: Buffer = rawBuf;
  let finalMime = mimeType;
  let finalDims = origDims;
  let resized = false;

  if (needsDownscale) {
    const downscaled = tryDownscaleImageOnHost(absolutePath, maxLongEdge);
    if (downscaled && (downscaled.buffer.length < rawBuf.length || mimeType === 'image/bmp')) {
      finalBuf = downscaled.buffer;
      finalMime = downscaled.mimeType;
      finalDims = readImageDimensions(finalBuf, finalMime) || origDims;
      resized = true;
    } else if (rawBuf.length > FALLBACK_MAX_UNRESIZED_BYTES) {
      throw new Error(
        `Image "${relativePath}" is ${(rawBuf.length / (1024 * 1024)).toFixed(1)} MB and no host image resizer (python3-pillow, imagemagick, ffmpeg, or sips) was available to downscale it safely for vision input.`
      );
    }
  }

  const dataUrl = `data:${finalMime};base64,${finalBuf.toString('base64')}`;
  const estimatedTokens = estimateVisionImageTokens(finalDims?.width, finalDims?.height);

  return {
    relativePath,
    absolutePath,
    mimeType: finalMime,
    dataUrl,
    width: finalDims?.width ?? null,
    height: finalDims?.height ?? null,
    originalWidth: origDims?.width ?? null,
    originalHeight: origDims?.height ?? null,
    originalBytes: stat.size,
    encodedBytes: finalBuf.length,
    resized,
    estimatedTokens,
  };
}

/**
 * Formats a concise human- and model-readable metadata summary for a loaded vision image.
 */
export function formatLoadedImageSummary(img: LoadedVisionImage): string {
  const origKb =
    img.originalBytes >= 1024 * 1024
      ? `${(img.originalBytes / (1024 * 1024)).toFixed(2)} MB`
      : `${Math.max(1, Math.round(img.originalBytes / 1024))} KB`;
  const encKb = `${Math.max(1, Math.round(img.encodedBytes / 1024))} KB`;
  const dims =
    img.width && img.height ? `${img.width}x${img.height}` : 'unknown dimensions';
  const resizeNote =
    img.resized && img.originalWidth && img.originalHeight
      ? ` (downscaled from ${img.originalWidth}x${img.originalHeight}, ${origKb} -> ${encKb} for fast vision)`
      : img.resized
        ? ` (optimized from ${origKb} -> ${encKb} for fast vision)`
        : ` (${origKb})`;
  return `${img.relativePath} [${img.mimeType}, ${dims}${resizeNote}]`;
}

/**
 * Auto-discovers a sibling `mmproj*.gguf` vision projector in the exact same directory
 * as a local model GGUF file (matching filename stem tokens, or accepting the sole
 * `mmproj*.gguf` in a model-specific directory).
 */
export function findSiblingMmprojPath(modelAbsPath: string): string | null {
  try {
    const resolved = path.resolve(modelAbsPath);
    if (!fs.existsSync(resolved)) return null;
    const dir = path.dirname(resolved);
    const modelFilename = path.basename(resolved);
    if (modelFilename.toLowerCase().includes('mmproj')) return null;

    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const candidates = entries
      .filter(
        (e) =>
          (e.isFile() || e.isSymbolicLink()) &&
          e.name.toLowerCase().endsWith('.gguf') &&
          e.name.toLowerCase().includes('mmproj')
      )
      .map((e) => e.name);

    if (candidates.length === 0) return null;

    const stemTokens = modelFilename
      .toLowerCase()
      .replace(/\.gguf$/i, '')
      .replace(/-\d{5}-of-\d{5}$/i, '')
      .split(/[-_.]+/)
      .filter(
        (t) =>
          t.length >= 3 &&
          !/^(q\d|iq\d|f16|f32|bf16|mxfp\d|instruct|chat|gguf|model|part|shard)$/.test(t)
      );

    let bestName: string | null = null;
    let bestScore = -1;
    // Prefer higher precision (bf16/f16) as tie-breaker when token overlap is equal
    let bestPrecisionRank = -1;

    for (const cand of candidates) {
      const lower = cand.toLowerCase();
      const score = stemTokens.reduce((acc, tok) => (lower.includes(tok) ? acc + 1 : acc), 0);
      const precRank = lower.includes('bf16')
        ? 4
        : lower.includes('f16')
          ? 3
          : lower.includes('f32')
            ? 2
            : lower.includes('q8')
              ? 1
              : 0;
      if (score > bestScore || (score === bestScore && precRank > bestPrecisionRank)) {
        bestScore = score;
        bestPrecisionRank = precRank;
        bestName = cand;
      }
    }

    if (!bestName) return null;

    // Require stem token overlap when multiple unrelated models might share a flat models/ folder;
    // if there is only one non-mmproj model family in this folder, allow a single generic mmproj-F16.gguf.
    if (bestScore >= 1) {
      return path.join(dir, bestName);
    }

    if (candidates.length === 1) {
      const otherModels = entries.filter((e) => {
        if (!(e.isFile() || e.isSymbolicLink())) return false;
        const lower = e.name.toLowerCase();
        if (!lower.endsWith('.gguf') || lower.includes('mmproj')) return false;
        const shardMatch = e.name.match(/-(\d{5})-of-\d{5}\.gguf$/i);
        // Count shard 00001 as one model family; skip only secondary shards (>1)
        if (shardMatch && Number.parseInt(shardMatch[1], 10) > 1) return false;
        return true;
      });
      if (otherModels.length <= 1) {
        return path.join(dir, bestName);
      }
    }
  } catch {
    // ignore filesystem errors
  }
  return null;
}
