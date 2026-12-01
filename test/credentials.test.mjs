import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import plugin from '../index.mjs';
import { loadOcrKey, OCR_PROVIDER } from '../src/credentials.mjs';

test('plugin registers a native password sign-in for a dedicated provider with no chat models', async () => {
  const hooks = await plugin();
  const config = {};
  await hooks.config(config);
  assert.equal(config.provider[OCR_PROVIDER].name, 'DeepSeek OCR');
  assert.deepEqual(config.provider[OCR_PROVIDER].models, {});
  assert.equal(hooks.auth.provider, OCR_PROVIDER);
  assert.equal(hooks.auth.single, true);
  assert.equal(hooks.auth.methods[0].type, 'api');
  assert.deepEqual(Object.keys(hooks.tool), ['deepseek_ocr']);
});

test('reads only the dedicated Magpie API key and notices key rotation and sign-out', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'magpie-ocr-auth-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'plugin-auth.json');
  assert.equal(await loadOcrKey(directory), undefined);
  const save = (entries) => writeFile(file, JSON.stringify({
    deepseek: { type: 'api', key: 'unrelated-chat-key' },
    ...entries,
  }));
  await save({ [OCR_PROVIDER]: { type: 'api', key: 'first-ocr-test-key' } });
  assert.equal(await loadOcrKey(directory), 'first-ocr-test-key');
  await save({ [OCR_PROVIDER]: { type: 'api', key: 'rotated-ocr-test-key' } });
  assert.equal(await loadOcrKey(directory), 'rotated-ocr-test-key');
  await save({ [OCR_PROVIDER]: { type: 'oauth', access: 'unrelated-oauth-secret' } });
  assert.equal(await loadOcrKey(directory), undefined);
  await save({});
  assert.equal(await loadOcrKey(directory), undefined);
  await writeFile(file, '{broken');
  await assert.rejects(loadOcrKey(directory), /KEY_STORE_UNAVAILABLE/);
});
