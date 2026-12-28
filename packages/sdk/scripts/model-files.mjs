// Puts the models of the guard into the npm package while packing, and removes the copies afterwards.
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(packageDir, '../../ml/artifacts');
const target = join(packageDir, 'artifacts');
const files = [
  'vetoguard_int8.onnx',
  'purpose_int8.onnx',
  'vocab.json',
  'tokenizer_config.json',
  'labels.json',
];

rmSync(target, { recursive: true, force: true });
if (process.argv[2] === 'copy') {
  mkdirSync(target);
  for (const file of files) copyFileSync(join(source, file), join(target, file));
}
