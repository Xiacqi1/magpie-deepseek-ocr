import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { problem } from './approval.mjs';

const run = promisify(execFile);

export async function confirmUpload({ path, destination, pageCount, sha256, size }) {
  const message = `Allow one OCR upload of this whole file to DeepSeek?\n\nDestination: ${destination}\nFile: ${path}\nPages: ${pageCount}\nSize: ${size} bytes\nSHA-256: ${sha256}\n\nThe file will be sent as-is.`;
  let command;
  let args;
  let env = process.env;
  switch (process.platform) {
    case 'win32': {
      command = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const script = `Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
        $choice = [System.Windows.Forms.MessageBox]::Show($env:MAGPIE_OCR_DIALOG, 'Magpie DeepSeek OCR', 'YesNo', 'Question', 'Button2')
        if ($choice -eq 'Yes') { Write-Output 'approved' }`;
      args = ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
      env = { ...env, MAGPIE_OCR_DIALOG: message };
      break;
    }
    case 'darwin':
      command = '/usr/bin/osascript';
      args = ['-e', 'on run argv', '-e', 'try', '-e', 'set choice to display dialog (item 1 of argv) with title "Magpie DeepSeek OCR" buttons {"Deny", "Allow upload"} default button "Deny" cancel button "Deny"', '-e', 'return button returned of choice', '-e', 'on error number -128', '-e', 'return "Deny"', '-e', 'end try', '-e', 'end run', '--', message];
      break;
    case 'linux':
      command = 'zenity';
      args = ['--question', '--title=Magpie DeepSeek OCR', '--no-markup', '--default-cancel', '--ok-label=Allow upload', '--cancel-label=Deny', `--text=${message}`];
      break;
    default:
      throw problem('APPROVAL_UI_UNAVAILABLE', 'This operating system has no supported approval dialog.');
  }

  try {
    const { stdout } = await run(command, args, { env, timeout: 120000, windowsHide: true });
    if (process.platform === 'win32') return stdout.trim() === 'approved';
    if (process.platform === 'darwin') return stdout.trim() === 'Allow upload';
    return true;
  } catch (error) {
    if (process.platform === 'linux' && error.code === 1 && !error.stderr?.trim()) return false;
    throw problem('APPROVAL_UI_UNAVAILABLE', 'The local confirmation dialog could not complete. Linux requires a graphical session with Zenity.');
  }
}
