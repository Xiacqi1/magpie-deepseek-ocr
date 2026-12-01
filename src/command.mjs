import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { APPROVAL_DIR, approveFile, problem } from './approval.mjs';
import { confirmUpload } from './confirmation.mjs';
import { connectMagpie } from './magpie.mjs';

const toolName = /^(?:[A-Za-z0-9_-]+_)?deepseek_ocr(?:_\d+)?$/;

function readAnswer(answer, approvalId) {
  const content = answer?.content?.[0];
  if (content?.type === 'text' && typeof content.text === 'string') {
    if (answer.isError) throw new Error(content.text.replaceAll(approvalId, '[redacted]'));
    try {
      const result = JSON.parse(content.text);
      if (Number.isInteger(result?.pageCount) && Array.isArray(result.pages)) return result;
    } catch {
      // The OCR tool returns one JSON object in the MCP text result.
    }
  }
  throw problem('OCR_INVALID_RESULT', 'Magpie returned an unreadable OCR result.');
}

export async function runOcrCommand(path, page, {
  approvalDir = APPROVAL_DIR,
  confirm = confirmUpload,
  connect = connectMagpie,
} = {}) {
  const rpc = await connect();
  let listing;
  try {
    listing = await rpc('tools/list');
  } catch {
    throw problem('MAGPIE_UNAVAILABLE', 'Could not list tools on the local Magpie gateway. Check that Magpie is running and serving Plugin tools.');
  }
  if (!Array.isArray(listing?.tools)) throw problem('OCR_INVALID_RESULT', 'Magpie returned an unreadable tool list.');
  const names = listing.tools.map((tool) => tool?.name).filter((name) => typeof name === 'string' && toolName.test(name));
  if (!names.length) throw problem('OCR_TOOL_NOT_FOUND', 'Enable this plugin in Magpie and check that Plugin tools is enabled.');
  if (names.length > 1) throw problem('OCR_TOOL_AMBIGUOUS', 'Enable only one DeepSeek OCR tool in Magpie.');

  const grant = await approveFile(path, { approvalDir, confirm, page });
  const args = { path: grant.path, approval_id: grant.id };
  if (page !== undefined) args.page = page;
  let answer;
  try {
    answer = await rpc('tools/call', { name: names[0], arguments: args });
  } catch {
    throw problem('MAGPIE_OCR_UNAVAILABLE', 'Magpie did not return an OCR result. The command did not retry.');
  } finally {
    await unlink(join(approvalDir, grant.id)).catch(() => {});
  }
  return readAnswer(answer, grant.id);
}
