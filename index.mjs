import { createTool } from './src/ocr.mjs';

export default async function deepSeekOCR() {
  return { tool: { deepseek_ocr: createTool() } };
}
