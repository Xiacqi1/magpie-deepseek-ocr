import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runOcrCommand } from '../src/command.mjs';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../ocr.mjs', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip3sAAAAASUVORK5CYII=', 'base64');
const listing = { tools: [{ name: 'idea-product_deepseek_ocr' }] };
const asConnection = (rpc) => async () => rpc;
const pages = { pageCount: 1, pages: [{ page: 1, text: 'Invoice', truncated: false }] };
const magpieResult = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });

async function fixture(t) {
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'magpie-ocr-command-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'scan with spaces.png');
  await writeFile(path, png);
  return { path, approvalDir: join(folder, 'approvals') };
}

test('one command prompts once and returns the Magpie result without revealing the grant', async (t) => {
  const { path, approvalDir } = await fixture(t);
  let accepted = false;
  let calls = 0;
  const result = await runOcrCommand(path, 1, {
    approvalDir,
    confirm: async (file) => {
      assert.equal(file.path, path);
      assert.equal(file.destination, 'https://api.deepseek.com/v1/tools/ocr');
      assert.equal(accepted, false);
      accepted = true;
      return true;
    },
    connect: asConnection(async (method, params) => {
      if (method === 'tools/list') return listing;
      assert.equal(accepted, true);
      assert.equal(method, 'tools/call');
      calls++;
      assert.equal(params.name, 'idea-product_deepseek_ocr');
      assert.equal(params.arguments.path, path);
      assert.match(params.arguments.approval_id, /^[a-f\d]{64}$/);
      assert.equal(params.arguments.page, 1);
      return magpieResult(JSON.stringify(pages));
    }),
  });
  assert.deepEqual(result, pages);
  assert.equal(calls, 1);
});

test('rejection, invalid pages, and an ambiguous tool list never make an OCR request', async (t) => {
  const { path, approvalDir } = await fixture(t);
  const connect = asConnection(async (method) => {
    assert.equal(method, 'tools/list');
    return listing;
  });
  await assert.rejects(runOcrCommand(path, 1, { approvalDir, connect, confirm: async () => false }), /APPROVAL_DECLINED/);
  await assert.rejects(runOcrCommand(path, 2, { approvalDir, connect, confirm: async () => assert.fail('unexpected prompt') }), /INVALID_PAGE/);
  await assert.rejects(runOcrCommand(path, undefined, {
    approvalDir,
    connect: asConnection(async () => ({ tools: [...listing.tools, { name: 'idea-product_deepseek_ocr_2' }] })),
    confirm: async () => assert.fail('unexpected prompt'),
  }), /OCR_TOOL_AMBIGUOUS/);
});

test('reports a tool error without returning an approval ID or retrying', async (t) => {
  const { path, approvalDir } = await fixture(t);
  let calls = 0;
  await assert.rejects(runOcrCommand(path, undefined, {
    approvalDir,
    confirm: async () => true,
    connect: asConnection(async (method, params) => {
      if (method === 'tools/list') return listing;
      calls++;
      return magpieResult(`KEY_MISSING: Enter a key in Magpie. ${params.arguments.approval_id}`, true);
    }),
  }), /^Error: KEY_MISSING: Enter a key in Magpie\. \[redacted\]$/);
  assert.equal(calls, 1);
});


test('rejects a remote gateway before using the OCR tool', async (t) => {
  const { path } = await fixture(t);
  await assert.rejects(exec(process.execPath, [cli, path], {
    env: { ...process.env, MAGPIE_ADDR: 'magpie.example:3425' },
    windowsHide: true,
  }), (error) => /MAGPIE_NOT_LOCAL/.test(error.stderr));
});

test('the OCR CLI reaches the local gateway without the Magpie executable on PATH', async (t) => {
  const { path } = await fixture(t);
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    calls.push([req.url, request.method]);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tools: [{ name: 'example_deepseek_ocr' }] } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  await assert.rejects(exec(process.execPath, [cli, path, '--page', '2'], {
    env: { ...process.env, PATH: '', MAGPIE_ADDR: `127.0.0.1:${server.address().port}` },
    windowsHide: true,
  }), (error) => /INVALID_PAGE/.test(error.stderr));
  assert.deepEqual(calls, [['/mcp/magpie/tools', 'tools/list']]);
});
