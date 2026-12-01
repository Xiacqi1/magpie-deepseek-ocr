import { fileURLToPath } from 'node:url';
import { loadOcrKey, OCR_PROVIDER } from './src/credentials.mjs';
import { createTool } from './src/ocr.mjs';

export default async function deepSeekOCR({ directory } = {}) {
  return {
    config(config) {
      config.provider ??= {};
      config.provider[OCR_PROVIDER] ??= { name: 'DeepSeek OCR', models: {} };
    },
    auth: {
      provider: OCR_PROVIDER,
      single: true,
      methods: [{ type: 'api', label: 'DeepSeek OCR API Key', placeholder: 'sk-…' }],
    },
    tool: { deepseek_ocr: createTool({
      getKey: () => loadOcrKey(directory),
      commandPath: fileURLToPath(new URL('./ocr.mjs', import.meta.url)),
    }) },
  };
}
