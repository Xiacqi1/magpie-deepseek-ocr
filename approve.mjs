#!/usr/bin/env node
import { approveFile } from './src/approval.mjs';
import { confirmUpload } from './src/confirmation.mjs';

const [path, ...extra] = process.argv.slice(2);
if (path === '--help' && extra.length === 0) {
  console.log('Usage: magpie-ocr-approve <absolute local PDF, PNG or JPEG path>');
} else if (!path || extra.length !== 0) {
  console.error('Usage: magpie-ocr-approve <absolute local PDF, PNG or JPEG path>');
  process.exitCode = 2;
} else {
  try {
    const { id, path: approvedPath, expires } = await approveFile(path, { confirm: confirmUpload });
    console.log(JSON.stringify({ path: approvedPath, approval_id: id, expires_at: new Date(expires).toISOString() }));
  } catch (error) {
    console.error(error.code ? 'APPROVAL_STORE: Could not save the local approval.' : error.message);
    process.exitCode = 1;
  }
}
