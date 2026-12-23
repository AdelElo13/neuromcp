import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fetchModelFile } from './fetch-model-file.mjs';

const MODEL_URL =
  'https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/main/onnx/model_quantized.onnx';

const MODEL_DIR = resolve(process.cwd(), 'models');
const MODEL_PATH = resolve(MODEL_DIR, 'bge-small-en-v1.5.onnx');

async function main(): Promise<void> {
  if (existsSync(MODEL_PATH)) {
    process.stderr.write(`Model already exists at ${MODEL_PATH}, skipping download.\n`);
    return;
  }

  mkdirSync(MODEL_DIR, { recursive: true });
  process.stderr.write(`Downloading bge-small-en-v1.5 quantized ONNX model...\n`);
  process.stderr.write(`  URL: ${MODEL_URL}\n`);
  process.stderr.write(`  Destination: ${MODEL_PATH}\n`);

  try {
    await fetchModelFile(MODEL_URL, MODEL_PATH);

    process.stderr.write('Download complete.\n');
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Download failed: ${message}\n`);
    process.stderr.write('You can manually download the model from:\n');
    process.stderr.write(`  ${MODEL_URL}\n`);
    process.stderr.write(`And place it at: ${MODEL_PATH}\n`);
    // Do NOT exit(1) — this may run as postinstall and should not block npm install
  }
}

main();
