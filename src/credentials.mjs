import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { problem } from './approval.mjs';

export const OCR_PROVIDER = 'deepseek-ocr';

export async function loadOcrKey(directory) {
  if (!directory) return undefined;
  let signIns;
  try {
    // Magpie's tool context does not expose the provider auth hook.
    signIns = JSON.parse(await readFile(join(directory, 'plugin-auth.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw problem('KEY_STORE_UNAVAILABLE', 'Could not read Magpie’s plugin sign-ins.');
  }
  if (!signIns || typeof signIns !== 'object' || Array.isArray(signIns)) {
    throw problem('KEY_STORE_UNAVAILABLE', 'Magpie’s plugin sign-ins are not readable.');
  }
  const entry = signIns[OCR_PROVIDER];
  if (entry?.type !== 'api' || typeof entry.key !== 'string') return undefined;
  const key = entry.key.trim();
  if (!key) return undefined;
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw problem('KEY_INVALID', 'Replace the OCR API key in the DeepSeek OCR sign-in in Magpie.');
  }
  return key;
}
