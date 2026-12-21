/**
 * Copy the standalone bundle into the extension's public/ directory so the
 * popup can offer it as a download (the extension is the only install step).
 */
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'app/native-server/dist-standalone/chromabridge-bridge.mjs');
const targetDir = path.join(root, 'app/chrome-extension/public/bridge');
const target = path.join(targetDir, 'chromabridge-bridge.mjs');

mkdirSync(targetDir, { recursive: true });
copyFileSync(source, target);
const size = statSync(target).size;
console.log(`[copy-bridge] ${target} (${(size / 1024 / 1024).toFixed(2)} MB)`);
