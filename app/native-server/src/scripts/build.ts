import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const distDir = path.join(__dirname, '..', '..', 'dist');

console.log('清理上次构建...');
try {
  fs.rmSync(distDir, { recursive: true, force: true });
} catch {
  // Ignore: directory may not exist.
}

fs.mkdirSync(path.join(distDir, 'logs'), { recursive: true });

console.log('编译 TypeScript...');
execSync('tsc', { stdio: 'inherit' });

console.log('添加可执行权限...');
for (const file of ['index.js', 'standalone/entry.js']) {
  const filePath = path.join(distDir, file);
  if (fs.existsSync(filePath)) {
    fs.chmodSync(filePath, 0o755);
  }
}

console.log('构建完成。单文件产物请运行: node scripts/build-standalone.mjs');
