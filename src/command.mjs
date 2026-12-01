import { execFile } from 'node:child_process';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { APPROVAL_DIR, approveFile, problem } from './approval.mjs';
import { confirmUpload } from './confirmation.mjs';

const run = promisify(execFile);

async function runLocalMagpie(args, gateway) {
  const { stdout } = await run('magpie', args, {
    encoding: 'utf8',
    env: { ...process.env, MAGPIE_GATEWAY: gateway ?? '', NO_COLOR: '1' },
    maxBuffer: 8 * 1024 * 1024,
    timeout: args[0] === 'tool' ? 65000 : 10000,
    windowsHide: true,
  });
  return stdout;
}

async function localGateway(runMagpie) {
  let status;
  try {
    status = JSON.parse(await runMagpie(['status', '--json']));
  } catch {
    throw problem('MAGPIE_UNAVAILABLE', 'Start Magpie and make sure the magpie command is on PATH.');
  }
  if (!status?.running) throw problem('MAGPIE_UNAVAILABLE', 'Start the local Magpie gateway before using OCR.');
  const gateway = URL.canParse(status.url) ? new URL(status.url) : undefined;
  if (!gateway || !['http:', 'https:'].includes(gateway.protocol) ||
      !['127.0.0.1', '[::1]'].includes(gateway.hostname) || gateway.username || gateway.password) {
    throw problem('MAGPIE_NOT_LOCAL', 'Run this OCR command with a Magpie gateway on the same computer.');
  }
  return gateway.origin;
}

function readAnswer(output) {
  try {
    const answer = JSON.parse(output);
    const text = answer?.content?.[0];
    if (text?.type === 'text' && typeof text.text === 'string') return { text: text.text, isError: answer.isError === true };
  } catch {
    // A transport failure can return empty output instead of an MCP answer.
  }
  return undefined;
}

export async function runOcrCommand(path, page, {
  approvalDir = APPROVAL_DIR,
  confirm = confirmUpload,
  runMagpie = runLocalMagpie,
} = {}) {
  const gateway = await localGateway(runMagpie);
  let listing;
  try {
    listing = await runMagpie(['tools'], gateway);
  } catch {
    throw problem('MAGPIE_UNAVAILABLE', 'Start Magpie and make sure the magpie command is on PATH.');
  }
  const toolName = /^[ \t]*((?:[A-Za-z0-9_-]+_)?deepseek_ocr(?:_\d+)?)(?=\s|$)/gm;
  const names = [...listing.matchAll(toolName)].map((match) => match[1]);
  if (!names.length) throw problem('OCR_TOOL_NOT_FOUND', 'Enable this plugin in Magpie and run magpie tools to verify it.');
  if (names.length > 1) throw problem('OCR_TOOL_AMBIGUOUS', 'Enable only one DeepSeek OCR tool in Magpie.');

  const grant = await approveFile(path, { approvalDir, confirm, page });
  const args = ['tool', names[0], `--path=${grant.path}`, `--approval_id=${grant.id}`, '--json'];
  if (page !== undefined) args.push(`--page=${page}`);
  let answer;
  try {
    answer = readAnswer(await runMagpie(args, gateway));
  } catch (error) {
    answer = readAnswer(error.stdout);
    if (!answer?.isError) {
      throw problem('MAGPIE_OCR_UNAVAILABLE', 'Magpie did not return an OCR result. The command did not retry.');
    }
  } finally {
    await unlink(join(approvalDir, grant.id)).catch(() => {});
  }
  if (!answer) throw problem('OCR_INVALID_RESULT', 'Magpie returned an unreadable OCR result.');
  if (answer.isError) throw new Error(answer.text.replaceAll(grant.id, '[redacted]'));
  try {
    const result = JSON.parse(answer.text);
    if (Number.isInteger(result?.pageCount) && Array.isArray(result.pages)) return result;
  } catch {
    // The OCR tool returns one JSON object in the MCP text result.
  }
  throw problem('OCR_INVALID_RESULT', 'Magpie returned an unreadable OCR result.');
}
