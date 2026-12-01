#!/usr/bin/env node
import { runOcrCommand } from './src/command.mjs';

const usage = 'Usage: magpie-ocr <absolute local PDF, PNG or JPEG path> [--page <number>]';
const [path, flag, pageText, ...extra] = process.argv.slice(2);
if (path === '--help' && flag === undefined) {
  console.log(usage);
} else if (!path || extra.length || (flag !== undefined && (flag !== '--page' || !/^\d+$/.test(pageText ?? '')))) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const page = flag === undefined ? undefined : Number(pageText);
    const result = await runOcrCommand(path, page);
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.code ? 'OCR_LOCAL_ERROR: The local OCR command could not complete.' : error.message);
    process.exitCode = 1;
  }
}
