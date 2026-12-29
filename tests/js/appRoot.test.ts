import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  detectLlameroAppRoot,
  LLAMERO_APP_ROOT,
  resolveAppPath,
  resolveModelsDir,
} from '../../server/appRoot.ts';
import { CONFIG_FILE_PATH, resolveLocalModelPath } from '../../server/configStore.ts';

test('models.yaml and relative modelsDir stay anchored to LLAMERO_APP_ROOT regardless of cwd', () => {
  const prevCwd = process.cwd();
  try {
    process.chdir(os.tmpdir());

    assert.equal(CONFIG_FILE_PATH, path.join(LLAMERO_APP_ROOT, 'models.yaml'));
    assert.equal(resolveModelsDir('./models'), path.join(LLAMERO_APP_ROOT, 'models'));
    assert.equal(resolveModelsDir('models'), path.join(LLAMERO_APP_ROOT, 'models'));
    assert.equal(
      resolveLocalModelPath('./models/nonexistent-example.gguf', './models'),
      path.join(LLAMERO_APP_ROOT, 'models', 'nonexistent-example.gguf')
    );
    assert.equal(resolveAppPath('.llamad'), path.join(LLAMERO_APP_ROOT, '.llamad'));
  } finally {
    process.chdir(prevCwd);
  }
});

test('resolveModelsDir expands ~/ and preserves absolute paths', () => {
  assert.equal(resolveModelsDir('~/gguf-models'), path.join(os.homedir(), 'gguf-models'));
  assert.equal(resolveModelsDir('/mnt/nvme/models'), path.resolve('/mnt/nvme/models'));
});

test('detectLlameroAppRoot honors LLAMERO_APP_DIR environment override', () => {
  const prev = process.env.LLAMERO_APP_DIR;
  try {
    process.env.LLAMERO_APP_DIR = '~/custom-llamero-root';
    assert.equal(detectLlameroAppRoot(), path.resolve(os.homedir(), 'custom-llamero-root'));
  } finally {
    if (prev === undefined) delete process.env.LLAMERO_APP_DIR;
    else process.env.LLAMERO_APP_DIR = prev;
  }
});
