import { spawn } from 'node:child_process';

const port = process.argv[2];
const reminder = 'This command stopped to show the upgrade recommendation.';
let stopping = false;
let child;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true;
    child?.kill(signal);
  });
}

function start() {
  return new Promise((resolve, reject) => {
    child = spawn(process.execPath, [
      'node_modules/next/dist/bin/next', 'dev', '--hostname', 'localhost', '--port', port,
    ], { stdio: ['inherit', 'pipe', 'pipe'] });
    let recent = '';
    let stoppedForReminder = false;
    for (const [source, target] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      source.on('data', (chunk) => {
        target.write(chunk);
        recent = recent + chunk.toString();
        stoppedForReminder ||= recent.includes(reminder);
        recent = recent.slice(-reminder.length);
      });
    }
    child.once('error', reject);
    child.once('close', (code) => {
      child = undefined;
      resolve({ code: code ?? 1, stoppedForReminder });
    });
  });
}

let result = await start();
if (!stopping && result.code === 1 && result.stoppedForReminder) {
  console.log('Next.js đã hiện cảnh báo phiên bản. Đang thử chạy lại một lần.');
  result = await start();
}
process.exitCode = stopping ? 0 : result.code;
