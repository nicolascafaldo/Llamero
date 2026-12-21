import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StoreService } from '../../server/storeService.ts';

function makeStore(sha256?: string) {
  const store = new StoreService();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (store as any).getCatalog = async () => ({
    packages: [
      {
        id: 'test-persona',
        registryId: 'r',
        kind: 'persona',
        version: '1.0.0',
        license: 'MIT',
        author: 'x',
        ...(sha256 ? { sha256 } : {}),
        personaConfig: { name: 'T', systemPrompt: 'hi' },
      },
    ],
  });
  return store;
}

describe('store integrity reporting', () => {
  it('does not mark unhashed packages as verified and flags them', async () => {
    const res = await makeStore().inspectPackage('test-persona');
    assert.equal(res.audit.sha256Verified, false);
    assert.ok(res.audit.findings.some((f) => f.category === 'integrity' && f.severity === 'medium'));
    assert.equal(res.audit.blocked, false);
  });

  it('blocks on hash mismatch', async () => {
    const res = await makeStore('0'.repeat(64)).inspectPackage('test-persona');
    assert.equal(res.audit.blocked, true);
    assert.equal(res.audit.sha256Verified, false);
  });
});
