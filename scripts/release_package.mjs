import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);

const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));
const version = packageJson.version;
const packageName = packageJson.name;
const outputDir = resolve('releases');
const archiveName = `${packageName}-${version}.tgz`;
const archivePath = join(outputDir, archiveName);
const checksumPath = `${archivePath}.sha256`;
const metadataPath = join(outputDir, `${packageName}-${version}.release.json`);

mkdirSync(outputDir, { recursive: true });
for (const path of [archivePath, checksumPath, metadataPath]) {
  rmSync(path, { force: true });
}

const npmCli = process.env.npm_execpath;
const npm = npmCli ? process.execPath : (process.platform === 'win32' ? 'npm.cmd' : 'npm');
const npmArgs = npmCli ? [npmCli] : [];
const result = JSON.parse(execFileSync(npm, [...npmArgs,
  'pack', '--ignore-scripts', '--silent', '--json', '--pack-destination', outputDir,
], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  shell: !npmCli && process.platform === 'win32',
}))[0];
const generatedPath = join(outputDir, result.filename);
if (generatedPath !== archivePath) {
  renameSync(generatedPath, archivePath);
}

const archive = readFileSync(archivePath);
const sha256 = createHash('sha256').update(archive).digest('hex');
writeFileSync(checksumPath, `${sha256}  ${archiveName}\n`);
writeFileSync(metadataPath, `${JSON.stringify({
  schemaVersion: 1,
  name: packageName,
  version,
  archive: archiveName,
  sha256,
  engines: packageJson.engines,
  bundle: packageJson.dsh?.bundle,
  install: {
    desktopUi: 'DeepSeek Harness Desktop > Plugins > Add plugin > select the .tgz > Enable now',
    desktopCliWindows: '<DeepSeek Harness>\\resources\\runtime\\cli\\bin\\dsh.cmd plugin --profile desktop add <archive>',
    desktopCliPosix: '<DeepSeek Harness>/resources/runtime/cli/bin/dsh plugin --profile desktop add <archive>',
    webCli: 'dsh plugin --profile web add <archive>',
  },
}, null, 2)}\n`);

console.log(JSON.stringify({
  archive: archivePath,
  checksum: checksumPath,
  metadata: metadataPath,
  sha256,
}, null, 2));
