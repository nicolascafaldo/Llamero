import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  deleteSessionAttachments,
  estimateVisionImageTokens,
  findSiblingMmprojPath,
  formatAttachmentDisplayName,
  formatLoadedImageSummary,
  getImageMimeType,
  isImageFilePath,
  isUploadedAttachmentRef,
  loadWorkspaceImageForVision,
  readAttachmentTextFile,
  readImageDimensions,
  resolveAttachmentPath,
  saveSessionAttachment,
} from '../../server/visionService.ts';
import {
  buildLlamaServerCommand,
  createDefaultConfig,
  createDefaultLlamaArgs,
} from '../../server/configStore.ts';
import {
  estimatePayloadTokens,
  isVisionUnsupportedError,
} from '../../server/agentOrchestrator.ts';
import type { ModelEntry } from '../../shared/types.ts';

function makeMinimalPng(width: number, height: number): Buffer {
  // Valid PNG signature + IHDR chunk (enough for header dimension parsing & base64 loading)
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8); // IHDR length
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 2; // color type RGB
  return buf;
}

function makeMinimalJpeg(width: number, height: number): Buffer {
  // SOI + APP0 (minimal) + SOF0 with height/width + EOI
  const buf = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0
    0x00, 0x11, // length 17
    0x08, // precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, // 3 components
    0x01, 0x11, 0x00,
    0x02, 0x11, 0x00,
    0x03, 0x11, 0x00,
    0xff, 0xd9, // EOI
  ]);
  return buf;
}

describe('visionService image detection & header parsing', () => {
  it('recognizes supported image extensions and MIME types', () => {
    assert.equal(isImageFilePath('photos/IMG_001.JPG'), true);
    assert.equal(isImageFilePath('ui/screen.png'), true);
    assert.equal(isImageFilePath('diagram.webp'), true);
    assert.equal(isImageFilePath('src/App.tsx'), false);
    assert.equal(getImageMimeType('photo.jpeg'), 'image/jpeg');
    assert.equal(getImageMimeType('diagram.png'), 'image/png');
    assert.equal(getImageMimeType('README.md'), null);
  });

  it('parses PNG and JPEG dimensions without native dependencies', () => {
    const pngDims = readImageDimensions(makeMinimalPng(1280, 720), 'image/png');
    assert.deepEqual(pngDims, { width: 1280, height: 720 });

    const jpgDims = readImageDimensions(makeMinimalJpeg(1024, 768), 'image/jpeg');
    assert.deepEqual(jpgDims, { width: 1024, height: 768 });
  });

  it('loads a workspace image as a data URL and rejects path traversal', () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'llamero-vis-ws-'));
    try {
      const imgPath = path.join(tmpWs, 'sample.jpg');
      fs.writeFileSync(imgPath, makeMinimalJpeg(800, 600));

      const loaded = loadWorkspaceImageForVision(tmpWs, 'sample.jpg');
      assert.equal(loaded.relativePath, 'sample.jpg');
      assert.equal(loaded.mimeType, 'image/jpeg');
      assert.equal(loaded.width, 800);
      assert.equal(loaded.height, 600);
      assert.ok(loaded.dataUrl.startsWith('data:image/jpeg;base64,'));
      assert.equal(loaded.estimatedTokens, estimateVisionImageTokens(800, 600));
      assert.ok(formatLoadedImageSummary(loaded).includes('800x600'));

      assert.throws(() => loadWorkspaceImageForVision(tmpWs, '../etc/passwd'), /Access denied/);
    } finally {
      fs.rmSync(tmpWs, { recursive: true, force: true });
    }
  });
});

describe('sibling mmproj discovery & buildLlamaServerCommand', () => {
  it('auto-attaches sibling mmproj*.gguf when not explicitly disabled', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'llamero-mmproj-'));
    try {
      const modelFile = path.join(tmpDir, 'Qwen3-VL-8B-Instruct-Q4_K_M.gguf');
      const mmprojFile = path.join(tmpDir, 'mmproj-Qwen3-VL-8B-BF16.gguf');
      fs.writeFileSync(modelFile, 'GGUF');
      fs.writeFileSync(mmprojFile, 'GGUF');

      assert.equal(findSiblingMmprojPath(modelFile), mmprojFile);

      const cfg = createDefaultConfig();
      cfg.modelsDir = tmpDir;
      const model: ModelEntry = {
        alias: 'qwen3-vl-8b',
        source: 'local',
        ggufPath: modelFile,
        capabilities: ['chat', 'tools', 'vision'],
        keepAliveSec: 300,
        wrapper: { type: 'none' },
        llamaArgs: createDefaultLlamaArgs(),
      };

      const built = buildLlamaServerCommand(cfg, model, 8081);
      const mmIdx = built.args.indexOf('--mmproj');
      assert.ok(mmIdx >= 0, 'Expected --mmproj to be auto-attached');
      assert.equal(built.args[mmIdx + 1], mmprojFile);
      assert.equal(built.autoMmprojPath, mmprojFile);

      // Respect explicit --no-mmproj override
      const disabledModel: ModelEntry = {
        ...model,
        llamaArgs: createDefaultLlamaArgs({ flags: { noMmproj: true } }),
      };
      const builtDisabled = buildLlamaServerCommand(cfg, disabledModel, 8081);
      assert.equal(builtDisabled.args.indexOf('--mmproj'), -1);
      assert.equal(builtDisabled.autoMmprojPath, null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('multimodal token estimation & vision error detection', () => {
  it('counts base64 image_url parts as realistic vision tokens instead of raw base64 chars', () => {
    const hugeBase64 = 'A'.repeat(400_000); // ~300KB raw image
    const conv = [
      { role: 'system', content: 'You are a helpful coding assistant.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is in these photos?' },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${hugeBase64}` } },
          { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${hugeBase64}` } },
        ],
      },
    ];
    const est = estimatePayloadTokens(conv);
    // Two images (~1536 tok) + tiny text (~40 tok) — must stay far below naive 200,000 tok!
    assert.ok(est > 1400 && est < 3000, `Expected ~1600 tokens, got ${est}`);
  });

  it('detects llama-server multimodal/mmproj unsupported errors', () => {
    assert.equal(isVisionUnsupportedError('image input is not supported - hint: if this is unexpected, you may need to provide the mmproj'), true);
    assert.equal(isVisionUnsupportedError('context_length_exceeded: exceeds the available context size'), false);
  });
});

describe('uploaded session attachments (@upload/ refs)', () => {
  it('saves, loads, previews, blocks traversal, and cleans up uploaded attachments', () => {
    const testSessionId = `test_att_${Date.now()}`;
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'llamero-att-ws-'));
    try {
      const savedImg = saveSessionAttachment(
        testSessionId,
        '../evil/../../My Photo (1).JPG',
        makeMinimalJpeg(640, 480),
        'image/jpeg'
      );
      assert.equal(isUploadedAttachmentRef(savedImg.ref), true);
      assert.equal(savedImg.isImage, true);
      assert.equal(savedImg.displayName, 'My-Photo-1.jpg');
      assert.equal(formatAttachmentDisplayName(savedImg.ref), 'My-Photo-1.jpg');

      const loadedImg = loadWorkspaceImageForVision(tmpWs, savedImg.ref);
      assert.equal(loadedImg.mimeType, 'image/jpeg');
      assert.equal(loadedImg.width, 640);
      assert.equal(loadedImg.height, 480);
      assert.ok(loadedImg.dataUrl.startsWith('data:image/jpeg;base64,'));

      const savedTxt = saveSessionAttachment(
        testSessionId,
        'notes.md',
        Buffer.from('# Hello\nLine two\nLine three', 'utf8'),
        'text/markdown'
      );
      assert.equal(savedTxt.isImage, false);
      const textRead = readAttachmentTextFile(tmpWs, savedTxt.ref, { startLine: 2, endLine: 3 });
      assert.equal(textRead.content, 'Line two\nLine three');
      assert.equal(textRead.lineCount, 3);

      // Must reject path traversal outside .llamad/attachments/
      assert.throws(
        () => resolveAttachmentPath(tmpWs, '@upload/../../package.json'),
        /escapes storage boundary/
      );

      // Cleanup removes the session attachment directory cleanly
      deleteSessionAttachments(testSessionId);
      assert.equal(fs.existsSync(savedImg.absolutePath), false);
    } finally {
      deleteSessionAttachments(testSessionId);
      fs.rmSync(tmpWs, { recursive: true, force: true });
    }
  });
});

