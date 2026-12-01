import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, join } from 'node:path';

export const OCR_URL = 'https://api.deepseek.com/v1/tools/ocr';
export const APPROVAL_DIR = join(homedir(), '.magpie-deepseek-ocr');
export const MAX_PAGES = 5;
const MAX_BYTES = 8 * 1024 * 1024;
const GRANT_LIFETIME_MS = 10 * 60 * 1000;
const USED_MARKER = /^\.used-[0-9a-f]{64}$/;
const HASH = /^[0-9a-f]{64}$/;
const UNSAFE_PATH_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/;
const MIME = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

export function problem(code, message) {
  return new Error(`${code}: ${message}`);
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function isLocalPath(path) {
  if (typeof path !== 'string' || path.length > 4096 || UNSAFE_PATH_CHARS.test(path) || !isAbsolute(path)) return false;
  return process.platform !== 'win32' || /^[A-Za-z]:[\\/][^:]*$/.test(path);
}

async function canonicalPath(path) {
  try {
    const resolved = await realpath(path);
    if (isLocalPath(resolved)) return resolved;
  } catch {
    // Filesystem errors may contain the requested path.
  }
  throw problem('PATH_UNAVAILABLE', 'The local file could not be resolved.');
}

async function readBounded(path, limit, limitError, checkRealPath = false) {
  let file;
  try {
    const entry = await lstat(path);
    if (!entry.isFile()) throw problem('NOT_A_FILE', 'A regular local file is required.');
    file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await file.stat();
    if (!stat.isFile() || entry.dev !== stat.dev || entry.ino !== stat.ino) {
      throw problem('FILE_CHANGED', 'The local file changed while being opened.');
    }
    if (checkRealPath) {
      const resolved = await canonicalPath(path);
      const current = await lstat(resolved);
      if (resolved !== path || !current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino) {
        throw problem('PATH_OUTSIDE_APPROVAL', 'The local path changed while the file was being opened.');
      }
    }
    if (stat.size > limit) throw limitError;
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw problem('FILE_CHANGED', 'The local file size changed while being read.');
    return bytes.subarray(0, offset);
  } finally {
    await file?.close();
  }
}

async function readScan(path) {
  try {
    return await readBounded(path, MAX_BYTES, problem('FILE_LIMIT', 'The file exceeds the 8 MiB limit.'), true);
  } catch (error) {
    if (error.code) throw problem('FILE_UNREADABLE', 'The approved local file could not be read.');
    throw error;
  }
}

function fileType(path, bytes) {
  const mime = MIME[extname(path).toLowerCase()];
  const matches = {
    'application/pdf': () => bytes.subarray(0, 5).toString() === '%PDF-',
    'image/png': () => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'image/jpeg': () => bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
  };
  if (!mime || !matches[mime]()) throw problem('UNSUPPORTED_FILE', 'Choose a PDF, PNG or JPEG with a matching extension.');
  return mime;
}

async function countPages(bytes, mime) {
  if (mime !== 'application/pdf') return 1;
  let count;
  try {
    const { PDFDocument } = await import('pdf-lib');
    const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false });
    count = pdf.getPageCount();
  } catch {
    throw problem('INVALID_PDF', 'The PDF must be readable and unencrypted.');
  }
  if (count < 1 || count > MAX_PAGES) throw problem('PAGE_LIMIT', `Choose a PDF of 1–${MAX_PAGES} pages.`);
  return count;
}

async function checkApprovalDir(dir) {
  const entry = await lstat(dir);
  if (!entry.isDirectory() || (process.getuid && (entry.uid !== process.getuid() || (entry.mode & 0o077)))) {
    throw problem('APPROVAL_STORE', 'The approval directory must be private to the Magpie user.');
  }
}

async function removeExpiredClaims(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !USED_MARKER.test(entry.name)) continue;
    const marker = join(dir, entry.name);
    try {
      const stat = await lstat(marker);
      if (Date.now() - stat.mtimeMs >= GRANT_LIFETIME_MS) await rmdir(marker);
    } catch {
      // Another approval process may already have removed this marker.
    }
  }
}

export async function approveFile(input, { confirm, approvalDir = APPROVAL_DIR, now = Date.now, page }) {
  if (!isLocalPath(input)) throw problem('INVALID_PATH', 'Provide an absolute local file path.');
  const path = await canonicalPath(input);
  const bytes = await readScan(path);
  const mime = fileType(path, bytes);
  const pageCount = await countPages(bytes, mime);
  validatePage(page, pageCount);
  const sha256 = digest(bytes);
  const approved = await confirm({ path, destination: OCR_URL, pageCount, sha256, size: bytes.length });
  if (approved !== true) throw problem('APPROVAL_DECLINED', 'Upload approval was declined.');

  const id = randomBytes(32).toString('hex');
  const expires = now() + GRANT_LIFETIME_MS;
  const grant = { pathHash: digest(path), sha256, pageCount, expires, destination: OCR_URL };
  await mkdir(approvalDir, { recursive: true, mode: 0o700 });
  await checkApprovalDir(approvalDir);
  await removeExpiredClaims(approvalDir).catch(() => {});
  await writeFile(join(approvalDir, id), JSON.stringify(grant), { flag: 'wx', mode: 0o600 });
  return { id, path, expires };
}

export async function readApprovedFile(args, { approvalDir, signal, getKey }) {
  if (typeof args?.approval_id !== 'string' || !HASH.test(args.approval_id)) {
    throw problem('APPROVAL_REQUIRED', 'Ask the user to approve this file with magpie-ocr-approve.');
  }
  if (!isLocalPath(args.path)) throw problem('INVALID_PATH', 'Use the absolute local path from the approval command.');
  const grantPath = join(approvalDir, args.approval_id);
  let grant;
  try {
    await checkApprovalDir(approvalDir);
    const raw = await readBounded(grantPath, 1024, problem('APPROVAL_STORE', 'The approval record is invalid.'));
    grant = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw problem('APPROVAL_REQUIRED', 'This approval is missing or was already used.');
    throw problem('APPROVAL_STORE', 'The approval record could not be read safely.');
  }
  if (!grant || grant.destination !== OCR_URL || !HASH.test(grant.sha256) || !HASH.test(grant.pathHash) ||
      !Number.isInteger(grant.pageCount) || grant.pageCount < 1 || grant.pageCount > MAX_PAGES || !Number.isFinite(grant.expires)) {
    throw problem('APPROVAL_STORE', 'The approval record is invalid.');
  }
  if (grant.expires <= Date.now()) {
    await unlink(grantPath).catch(() => {});
    throw problem('APPROVAL_EXPIRED', 'Ask the user to approve this file again.');
  }
  if (digest(args.path) !== grant.pathHash || await canonicalPath(args.path) !== args.path) {
    throw problem('PATH_OUTSIDE_APPROVAL', 'The requested path differs from the approved real path.');
  }
  validatePage(args.page, grant.pageCount);
  const key = await getKey();
  if (!key) throw problem('KEY_MISSING', 'In Magpie, open Providers, choose Add Provider, and select DeepSeek OCR to enter your API key.');

  signal.throwIfAborted();
  const bytes = await readScan(args.path);
  if (digest(bytes) !== grant.sha256) throw problem('FILE_CHANGED', 'The file changed after approval. Ask the user to approve it again.');
  const mime = fileType(args.path, bytes);
  if (grant.expires <= Date.now()) throw problem('APPROVAL_EXPIRED', 'Ask the user to approve this file again.');
  signal.throwIfAborted();

  // Creating a new directory is exclusive across host processes. Keep the
  // claim through expiration so callers that already read the grant lose too.
  const claim = join(approvalDir, '.used-' + args.approval_id);
  try {
    await mkdir(claim, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw problem('APPROVAL_REQUIRED', 'This approval was already used.');
    throw problem('APPROVAL_STORE', 'The approval could not be consumed safely.');
  }
  await unlink(grantPath).catch(() => {});
  if (grant.expires <= Date.now()) throw problem('APPROVAL_EXPIRED', 'Ask the user to approve this file again.');
  return { bytes, mime, pageCount: grant.pageCount, key };
}

function validatePage(page, pageCount) {
  if (page !== undefined && (!Number.isInteger(page) || page < 1 || page > pageCount)) {
    throw problem('INVALID_PAGE', 'The requested page is outside the approved file.');
  }
}
