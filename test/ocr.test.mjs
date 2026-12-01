import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { approveFile } from '../src/approval.mjs';
import { createTool, OCR_URL } from '../src/ocr.mjs';
import plugin from '../index.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip3sAAAAASUVORK5CYII=', 'base64');

async function fixture(t, pageCount = 1, extension = 'png') {
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'magpie-ocr-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const approvalDir = join(folder, 'approvals');
  const path = join(folder, `scan.${extension}`);
  let bytes = png;
  if (extension === 'pdf') {
    const pdf = await PDFDocument.create();
    const image = await pdf.embedPng(png);
    for (let i = 0; i < pageCount; i++) pdf.addPage().drawImage(image);
    bytes = Buffer.from(await pdf.save());
  }
  await writeFile(path, bytes);
  const approve = (confirm = async () => true, now) => approveFile(path, { approvalDir, confirm, now });
  return { folder, approvalDir, path, bytes, approve };
}

function result(pages) {
  return new Response('\n\n' + JSON.stringify({ object: 'ocr.result', purpose: 'text_recognition', page_count: pages.length, pages }));
}

const onePage = () => result([{ index: 0, text: 'Invoice', finish_reason: 'stop' }]);

test('Magpie entry point exposes one tool with a closed argument schema', async () => {
  const { tool } = await plugin();
  assert.deepEqual(Object.keys(tool), ['deepseek_ocr']);
  assert.equal(tool.deepseek_ocr.args.additionalProperties, false);
  assert.equal(typeof tool.deepseek_ocr.execute, 'function');
});

test('uploads the confirmed PDF once and maps upstream pages to plain text', async (t) => {
  const f = await fixture(t, 2, 'pdf');
  const grant = await f.approve(async ({ path, destination, pageCount, sha256 }) => {
    assert.equal(path, f.path);
    assert.equal(destination, OCR_URL);
    assert.equal(pageCount, 2);
    assert.match(sha256, /^[a-f\d]{64}$/);
    return true;
  });
  let uploads = 0;
  const tool = createTool({ approvalDir: f.approvalDir, key: 'test-key', fetch: async (url, init) => {
    uploads++;
    assert.equal(url, 'https://api.deepseek.com/v1/tools/ocr');
    assert.equal(init.redirect, 'error');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer test-key');
    assert.equal(init.body.get('purpose'), 'text_recognition');
    assert.equal(init.body.get('file').name, 'scan.pdf');
    assert.deepEqual(Buffer.from(await init.body.get('file').arrayBuffer()), f.bytes);
    return result([
      { index: 1, text: 'Total: ¥42', finish_reason: 'length' },
      { index: 0, text: '<｜ref｜>text<｜/ref｜><｜box｜>[[1,2,3,4]]<｜/box｜>发票', finish_reason: 'stop' },
    ]);
  } });
  const args = { path: grant.path, approval_id: grant.id };
  assert.deepEqual(await tool.execute(args), {
    pageCount: 2,
    pages: [{ page: 1, text: '发票', truncated: false }, { page: 2, text: 'Total: ¥42', truncated: true }],
  });
  await assert.rejects(tool.execute(args), /APPROVAL_REQUIRED/);
  assert.equal(uploads, 1);
});

test('rejects missing, forged, declined, expired and out-of-scope grants before uploading', async (t) => {
  const f = await fixture(t);
  const tool = createTool({ approvalDir: f.approvalDir, key: 'test-key', fetch: async () => assert.fail('unexpected upload') });
  await assert.rejects(tool.execute({ path: f.path, approved: true }), /APPROVAL_REQUIRED/);
  await assert.rejects(tool.execute({ path: f.path, approval_id: 'a'.repeat(64) }), /APPROVAL_REQUIRED/);
  await assert.rejects(f.approve(async () => false), /APPROVAL_DECLINED/);
  const expired = await f.approve(undefined, () => 0);
  await assert.rejects(tool.execute({ path: f.path, approval_id: expired.id }), /APPROVAL_EXPIRED/);
  const grant = await f.approve();
  const another = join(f.folder, 'another.png');
  await writeFile(another, f.bytes);
  await assert.rejects(tool.execute({ path: another, approval_id: grant.id }), /PATH_OUTSIDE_APPROVAL/);
  await writeFile(f.path, Buffer.concat([f.bytes, Buffer.from('replacement')]));
  await assert.rejects(tool.execute({ path: f.path, approval_id: grant.id }), /FILE_CHANGED/);
});

test('concurrent calls consume a valid approval at most once', async (t) => {
  const f = await fixture(t);
  for (let round = 0; round < 12; round++) {
    const grant = await f.approve();
    let uploads = 0;
    const tool = createTool({ approvalDir: f.approvalDir, key: 'test-key', fetch: async () => { uploads++; return onePage(); } });
    const args = { path: grant.path, approval_id: grant.id };
    const calls = await Promise.allSettled(Array.from({ length: 12 }, () => tool.execute(args)));
    assert.equal(uploads, 1, 'only one request reached the upstream');
    assert.equal(calls.filter((call) => call.status === 'fulfilled').length, 1);
  }
});

test('a redirected parent directory is outside the approved real path even if its file matches', async (t) => {
  const f = await fixture(t);
  const source = join(f.folder, 'source');
  const moved = join(f.folder, 'moved');
  await mkdir(source);
  const path = join(source, 'scan.png');
  await writeFile(path, f.bytes);
  const grant = await approveFile(path, { approvalDir: f.approvalDir, confirm: async () => true });
  await rename(source, moved);
  await symlink(moved, source, process.platform === 'win32' ? 'junction' : 'dir');
  const tool = createTool({ approvalDir: f.approvalDir, key: 'test-key', fetch: async () => assert.fail('unexpected upload') });
  await assert.rejects(tool.execute({ path: grant.path, approval_id: grant.id }), /PATH_OUTSIDE_APPROVAL/);
});

test('page selection validates before upload and preserves source page numbers', async (t) => {
  const f = await fixture(t, 2, 'pdf');
  const grant = await f.approve();
  let uploads = 0;
  const tool = createTool({ approvalDir: f.approvalDir, key: 'test-key', fetch: async () => {
    uploads++;
    return result([
      { index: 0, text: 'First page', finish_reason: 'stop' },
      { index: 1, text: 'Second page', finish_reason: 'length' },
    ]);
  } });
  const args = { path: grant.path, approval_id: grant.id };
  await assert.rejects(tool.execute({ ...args, page: 3 }), /INVALID_PAGE/);
  assert.equal(uploads, 0);
  assert.deepEqual(await tool.execute({ ...args, page: 2 }), {
    pageCount: 2, pages: [{ page: 2, text: 'Second page', truncated: true }],
  });
});

test('handles a recognition error inside HTTP 200 and rejects an inconsistent page count', async (t) => {
  const f = await fixture(t);
  const grant = await f.approve();
  const tool = createTool({ approvalDir: f.approvalDir, key: 'test-key', fetch: async () =>
    Response.json({ error: { type: 'gateway_timeout_error', message: 'upstream detail' } }) });
  await assert.rejects(tool.execute({ path: grant.path, approval_id: grant.id }), /OCR_TIMEOUT/);
  const next = await f.approve();
  const invalid = createTool({ approvalDir: f.approvalDir, key: 'test-key', fetch: async () => result([]) });
  await assert.rejects(invalid.execute({ path: next.path, approval_id: next.id }), /OCR_INVALID_RESULT/);
});

test('reports a dropped upstream stream without returning its internal error', async (t) => {
  const f = await fixture(t);
  const grant = await f.approve();
  const tool = createTool({ approvalDir: f.approvalDir, key: 'test-key', fetch: async () => {
    return new Response(new ReadableStream({ start(controller) { controller.error(new Error('internal network detail')); } }));
  } });
  await assert.rejects(tool.execute({ path: grant.path, approval_id: grant.id }),
    (error) => /OCR_CONNECTION_ERROR/.test(error.message) && !error.message.includes('internal network detail'));
});

test('reports missing key, invalid key and timed-out streamed response with no retry', async (t) => {
  const f = await fixture(t);
  const grant = await f.approve();
  const options = { approvalDir: f.approvalDir };
  const args = { path: f.path, approval_id: grant.id };
  const noKey = createTool({ ...options, key: '', fetch: async () => assert.fail('unexpected upload') });
  await assert.rejects(noKey.execute(args), /KEY_MISSING/);
  const badKey = createTool({ ...options, key: 'bad', fetch: async () => new Response('secret path from provider', { status: 401 }) });
  await assert.rejects(badKey.execute(args), (error) => /KEY_REJECTED/.test(error.message) && !error.message.includes('secret path'));

  const second = await f.approve();
  let uploads = 0;
  const stalled = createTool({ ...options, key: 'test-key', timeoutMs: 100, fetch: async () => {
    uploads++;
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([10])); } }));
  } });
  await assert.rejects(stalled.execute({ ...args, approval_id: second.id }), /OCR_TIMEOUT/);
  await assert.rejects(stalled.execute({ ...args, approval_id: second.id }), /APPROVAL_REQUIRED/);
  assert.equal(uploads, 1);
});

test('rejects unsupported content and oversized PDFs before asking the user', async (t) => {
  const f = await fixture(t, 6, 'pdf');
  const confirm = async () => assert.fail('unexpected confirmation');
  await assert.rejects(f.approve(confirm), /PAGE_LIMIT/);
  await writeFile(f.path, png);
  await assert.rejects(f.approve(confirm), /UNSUPPORTED_FILE/);
  await writeFile(f.path, Buffer.alloc(8 * 1024 * 1024 + 1));
  await assert.rejects(f.approve(confirm), /FILE_LIMIT/);
});
