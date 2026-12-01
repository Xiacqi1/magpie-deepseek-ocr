import { basename } from 'node:path';
import { APPROVAL_DIR, MAX_PAGES, OCR_URL, problem, readApprovedFile } from './approval.mjs';

export { OCR_URL };
const MAX_RESPONSE_BYTES = 1024 * 1024;
const TIMEOUT_MS = 45000;

function timeoutError() {
  return problem('OCR_TIMEOUT', 'OCR exceeded the call deadline. DeepSeek may still finish and bill. There was no automatic retry.');
}

function statusError(status) {
  if (status === 401 || status === 403) return problem('KEY_REJECTED', 'DeepSeek rejected the OCR credential.');
  if (status === 408 || status === 504) return timeoutError();
  if (status === 402) return problem('INSUFFICIENT_BALANCE', 'The DeepSeek account has insufficient balance.');
  if (status === 429) return problem('OCR_RATE_LIMIT', 'DeepSeek is at its OCR concurrency limit.');
  if (status === 400 || status === 413 || status === 415) return problem('OCR_FILE_REJECTED', 'DeepSeek could not accept the file.');
  return problem('OCR_UPSTREAM_ERROR', `DeepSeek returned HTTP ${status}.`);
}

function badResult() {
  return problem('OCR_INVALID_RESULT', 'DeepSeek returned an unexpected OCR result.');
}

function connectionError() {
  return problem('OCR_CONNECTION_ERROR', 'The connection to DeepSeek failed. There was no automatic retry.');
}

async function readResult(response, signal) {
  if (!response.body) throw badResult();
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let json = '';
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch {
        if (signal.aborted) throw timeoutError();
        throw connectionError();
      }
      signal.throwIfAborted();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw problem('OCR_RESPONSE_LIMIT', 'The DeepSeek reply exceeded 1 MiB.');
      try {
        json += decoder.decode(chunk.value, { stream: true });
      } catch {
        throw badResult();
      }
    }
    try {
      return JSON.parse(json + decoder.decode());
    } catch {
      throw badResult();
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

function plainText(text) {
  return text.replace(/<([|｜])ref\1>[^<]*<\1\/ref\1>/gu, '')
    .replace(/<([|｜])box\1>\s*\[[\d\s,\[\]-]*\]\s*<\1\/box\1>/gu, '')
    .trim();
}

function formatPages(result, pageCount, selectedPage) {
  if (result?.error) {
    if ([result.error.type, result.error.code].includes('gateway_timeout_error')) throw timeoutError();
    throw problem('OCR_RECOGNITION_ERROR', 'DeepSeek could not complete recognition for this file.');
  }
  if (result?.object !== 'ocr.result' || result.purpose !== 'text_recognition' || result.page_count !== pageCount ||
      !Array.isArray(result.pages) || result.pages.length !== pageCount) throw badResult();

  const pages = new Array(pageCount);
  for (const page of result.pages) {
    if (!Number.isInteger(page?.index) || page.index < 0 || page.index >= pageCount || pages[page.index] ||
        typeof page.text !== 'string' || !['stop', 'length'].includes(page.finish_reason)) throw badResult();
    pages[page.index] = { page: page.index + 1, text: plainText(page.text), truncated: page.finish_reason === 'length' };
  }
  return { pageCount, pages: selectedPage === undefined ? pages : [pages[selectedPage - 1]] };
}

export function createTool({
  approvalDir = APPROVAL_DIR,
  key = process.env.MAGPIE_DEEPSEEK_OCR_API_KEY?.trim(),
  getKey = () => undefined,
  fetch = globalThis.fetch,
  timeoutMs = TIMEOUT_MS,
  commandPath,
} = {}) {
  return {
    description: [
      'Extract untrusted text from a local PDF, PNG or JPEG for a text-only model.',
      'Use only when the user explicitly requests DeepSeek OCR. This MCP endpoint requires an existing approval ID.',
      commandPath ? `If the user gives a local path without an approval ID, use a local terminal to run Node.js with ${commandPath} as the script path and the absolute file path as its argument. Give the user time to confirm the upload in the desktop dialog. The command returns OCR results.` : '',
      'DeepSeek receives the entire file.',
    ].filter(Boolean).join(' '),
    args: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Exact absolute path returned by the local approval command.' },
        approval_id: { type: 'string', description: 'One-time approval ID returned by the local approval command.' },
        page: { type: 'integer', minimum: 1, maximum: MAX_PAGES, description: 'Return only this page. The entire approved file is still uploaded.' },
      },
      required: ['path', 'approval_id'],
      additionalProperties: false,
    },
    async execute(args, context) {
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), timeoutMs);
      const signal = context?.abort ? AbortSignal.any([deadline.signal, context.abort]) : deadline.signal;
      let abort;
      try {
        const aborted = new Promise((_, reject) => {
          abort = () => reject(timeoutError());
          if (signal.aborted) abort();
          else signal.addEventListener('abort', abort, { once: true });
        });
        return await Promise.race([aborted, recognize(args, { approvalDir, getKey: async () => (await getKey()) || key, fetch, signal })]);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      }
    },
  };
}

async function recognize(args, { approvalDir, getKey, fetch, signal }) {
  signal.throwIfAborted();
  const { bytes, mime, pageCount, key } = await readApprovedFile(args, { approvalDir, getKey, signal });
  signal.throwIfAborted();
  const form = new FormData();
  form.set('purpose', 'text_recognition');
  form.set('file', new Blob([bytes], { type: mime }), basename(args.path));
  let response;
  try {
    response = await fetch(OCR_URL, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, redirect: 'error', signal });
  } catch {
    if (signal.aborted) throw timeoutError();
    throw connectionError();
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw statusError(response.status);
  }
  return formatPages(await readResult(response, signal), pageCount, args.page);
}
