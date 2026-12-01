import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { problem } from './approval.mjs';

const run = promisify(execFile);

function localGateway(addr) {
  const address = /^(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]|\[::\])?:(\d{1,5})$/.exec(addr);
  if (!address || Number(address[2]) < 1 || Number(address[2]) > 65535) {
    throw problem('MAGPIE_NOT_LOCAL', 'Use a loopback address for the local Magpie gateway.');
  }
  const host = ['[::]', '[::1]'].includes(address[1]) ? '[::1]' : '127.0.0.1';
  return `http://${host}:${Number(address[2])}`;
}

async function gatewayUrl() {
  if (process.env.MAGPIE_ADDR) return localGateway(process.env.MAGPIE_ADDR);
  const configRoot = process.env.XDG_CONFIG_HOME;
  const directory = configRoot && isAbsolute(configRoot) ? configRoot : join(homedir(), '.config');
  try {
    const { addr } = JSON.parse(await readFile(join(directory, 'magpie', 'gateway.json'), 'utf8'));
    if (typeof addr === 'string' && addr) return localGateway(addr);
  } catch (error) {
    if (error.message.startsWith('MAGPIE_NOT_LOCAL:')) throw error;
  }

  // Portable Magpie installations can keep gateway.json beside the app.
  let status;
  try {
    const { stdout } = await run('magpie', ['status', '--json'], { windowsHide: true, timeout: 5000 });
    status = JSON.parse(stdout);
  } catch {
    // The default port also works when only Node.js is on PATH.
  }
  if (status?.running && typeof status.url === 'string' && status.url.startsWith('http://')) {
    return localGateway(status.url.slice('http://'.length));
  }
  return localGateway('127.0.0.1:3425');
}

export async function connectMagpie() {
  const url = `${await gatewayUrl()}/mcp/magpie/tools`;
  return async (method, params = {}) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(method === 'tools/call' ? 65000 : 10000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw problem('MAGPIE_HTTP_ERROR', `Magpie returned HTTP ${response.status}.`);
    }
    const reply = await response.json();
    if (reply?.jsonrpc !== '2.0' || reply.id !== 1 || reply.error || !reply.result) {
      throw problem('MAGPIE_PROTOCOL_ERROR', 'Magpie did not return a valid tool response.');
    }
    return reply.result;
  };
}
