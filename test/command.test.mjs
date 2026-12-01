import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runOcrCommand } from '../src/command.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip3sAAAAASUVORK5CYII=', 'base64');
const listing = 'plugins\n  idea-product_deepseek_ocr   Extract text.\n    --path <text>\n';
const gateway = 'http://127.0.0.1:3425';
const status = JSON.stringify({ running: true, url: gateway });
const pages = { pageCount: 1, pages: [{ page: 1, text: 'Invoice', truncated: false }] };
const magpieResult = (text, isError = false) => JSON.stringify({ content: [{ type: 'text', text }], isError });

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
    runMagpie: async (args, target) => {
      if (args[0] === 'status') return status;
      assert.equal(target, gateway);
      if (args[0] === 'tools') return listing;
      assert.equal(accepted, true);
      calls++;
      assert.deepEqual(args.slice(0, 3), ['tool', 'idea-product_deepseek_ocr', `--path=${path}`]);
      assert.match(args[3], /^--approval_id=[a-f\d]{64}$/);
      assert.deepEqual(args.slice(4), ['--json', '--page=1']);
      return magpieResult(JSON.stringify(pages));
    },
  });
  assert.deepEqual(result, pages);
  assert.equal(calls, 1);
});

test('rejection, invalid pages, and an ambiguous tool list never make an OCR request', async (t) => {
  const { path, approvalDir } = await fixture(t);
  const runMagpie = async (args) => {
    if (args[0] === 'status') return status;
    assert.deepEqual(args, ['tools']);
    return listing;
  };
  await assert.rejects(runOcrCommand(path, 1, { approvalDir, runMagpie, confirm: async () => false }), /APPROVAL_DECLINED/);
  await assert.rejects(runOcrCommand(path, 2, { approvalDir, runMagpie, confirm: async () => assert.fail('unexpected prompt') }), /INVALID_PAGE/);
  await assert.rejects(runOcrCommand(path, undefined, {
    approvalDir,
    runMagpie: async (args) => args[0] === 'status' ? status : `${listing}  idea-product_deepseek_ocr_2   Another matching tool.`,
    confirm: async () => assert.fail('unexpected prompt'),
  }), /OCR_TOOL_AMBIGUOUS/);
});

test('reports a tool error without returning an approval ID or retrying', async (t) => {
  const { path, approvalDir } = await fixture(t);
  let calls = 0;
  await assert.rejects(runOcrCommand(path, undefined, {
    approvalDir,
    confirm: async () => true,
    runMagpie: async (args, target) => {
      if (args[0] === 'status') return status;
      assert.equal(target, gateway);
      if (args[0] === 'tools') return listing;
      calls++;
      const error = new Error(`command failed: ${args.join(' ')}`);
      error.stdout = magpieResult('KEY_MISSING: Enter a key in Magpie.', true);
      throw error;
    },
  }), /^Error: KEY_MISSING: Enter a key in Magpie\.$/);
  assert.equal(calls, 1);
});


test('rejects a remote gateway before the confirmation or any tool request', async (t) => {
  const { path, approvalDir } = await fixture(t);
  await assert.rejects(runOcrCommand(path, undefined, {
    approvalDir,
    runMagpie: async (args) => {
      assert.deepEqual(args, ['status', '--json']);
      return JSON.stringify({ running: true, url: 'https://magpie.example' });
    },
    confirm: async () => assert.fail('unexpected prompt'),
  }), /MAGPIE_NOT_LOCAL/);
});
