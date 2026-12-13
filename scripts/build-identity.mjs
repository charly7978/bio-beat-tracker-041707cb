import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const dist = 'dist';
const name = 'biobeat-build.json';
const commit = process.env.VERCEL_GIT_COMMIT_SHA ||
  execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Identidad de compilación inválida');
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
  });
}
const assets = Object.fromEntries(files(dist).filter(p => p !== join(dist, name)).sort().map(p =>
  [relative(dist, p), createHash('sha256').update(readFileSync(p)).digest('hex')]));
if (!assets['index.html']) throw new Error('Falta index.html');
writeFileSync(join(dist, name), JSON.stringify({ commit, qualification: 'development; clinical and device validation pending', assets }, null, 2) + '\n');
console.log('Bio Beat build identity:', commit, Object.keys(assets).length, 'assets');
