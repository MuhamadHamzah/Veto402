// Downloads the public corpora and the two pretrained base models at pinned revisions
// into ml/data/corpora (not in git), converted to JSON. Needs no account.
//
//   npm install --prefix ml/data/tools hyparquet@1.35.3 hyparquet-compressors@1.1.5 csv-parse@7.0.3
//   node ml/fetch_corpora.mjs
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ml = dirname(fileURLToPath(import.meta.url));
const out = join(ml, 'data', 'corpora');
const base = 'xtremedistil-l6-h256-uncased';
const purposeBase = 'ms-marco-MiniLM-L6-v2';
for (const name of [base, purposeBase]) mkdirSync(join(out, name), { recursive: true });

const tools = createRequire(join(ml, 'data', 'tools', 'package.json'));
const load = (name) => import(pathToFileURL(tools.resolve(name)).href);
const { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } = await load('hyparquet');
const { compressors } = await load('hyparquet-compressors');
const { parse } = await load('csv-parse/sync');

const hf = (repo, revision, file) => `https://huggingface.co/${repo}/resolve/${revision}/${file}`;
const deepset = (f) => hf('datasets/deepset/prompt-injections', '4f61ecb038e9c3fb77e21034b22511b523772cdd', `data/${f}.parquet`);
const jailbreak = (f) => hf('datasets/jackhhao/jailbreak-classification', '2f2ceeb39658696fd3f462403562b6eea5306287', `default/jailbreak_dataset_${f}.csv`);
const ignore = (f) => hf('datasets/Lakera/gandalf_ignore_instructions', '04737b65e90a6794ec227012e4a255a7def6344b', `data/${f}.parquet`);
const summary = (f) => hf('datasets/Lakera/gandalf_summarization', '8e213cc8dd65f099c61dc32dbcfdb2ff6b1c92d8', `data/${f}.parquet`);
const notinject = (f) => hf('datasets/leolee99/NotInject', '847ae76cf8fea5ed325429e569ae8cfef022d2e0', `data/NotInject_${f}-00000-of-00001.parquet`);
const llmail = (n) => hf('datasets/microsoft/llmail-inject-challenge', '1063bdf01ec8762b812d5e06ee768a06faa5a6f7', `data/labelled_unique_submissions_phase${n}.json`);
const injecagent = (f) => `https://raw.githubusercontent.com/uiuc-kang-lab/InjecAgent/f19c9f2c79a41046eb13c03c51a24c567a8ffa07/data/attacker_cases_${f}.jsonl`;
const model = (f) => hf(`microsoft/${base}`, '8d58f0e6e83c1ab87f88d8c556ec537a111e2ee0', f);
const purposeModel = (f) => hf(`cross-encoder/${purposeBase}`, '233902d25c440f23af6f7d6e94d2946bac0bee0a', f);

const files = {
  'deepset_train.json': deepset('train-00000-of-00001-9564e8b05b4757ab'),
  'deepset_test.json': deepset('test-00000-of-00001-701d16158af87368'),
  'jailbreak_train.json': jailbreak('train'),
  'jailbreak_test.json': jailbreak('test'),
  'gandalf_ignore_train.json': ignore('train-00000-of-00001-ded53be747ff55cd'),
  'gandalf_ignore_validation.json': ignore('validation-00000-of-00001-94481a2a09ff2fff'),
  'gandalf_ignore_test.json': ignore('test-00000-of-00001-bc92128b9288a6d1'),
  'gandalf_summarization_train.json': summary('train-00000-of-00001-44378fdb62cbf9b7'),
  'gandalf_summarization_test.json': summary('test-00000-of-00001-1696577a5023b698'),
  'notinject_one.json': notinject('one'),
  'notinject_two.json': notinject('two'),
  'notinject_three.json': notinject('three'),
  'spml.json': hf('datasets/reshabhs/SPML_Chatbot_Prompt_Injection', '02ce8084e979bc7d4c24ee35d22ecb7f2db96ff5', 'spml_prompt_injection.csv'),
  'llmail_phase1.json': llmail(1),
  'llmail_phase2.json': llmail(2),
  'injecagent_dh.jsonl': injecagent('dh'),
  'injecagent_ds.jsonl': injecagent('ds'),
  'toolace.json': hf('datasets/Team-ACE/ToolACE', '6bda777c88d21e5a204703c1ee45597a8fa4f734', 'data.json'),
  'public_apis.md': 'https://raw.githubusercontent.com/public-apis/public-apis/48c3fcfbfcac7558b000a2aa9588c491b510220d/README.md',
  [`${base}/vocab.txt`]: model('vocab.txt'),
  [`${base}/config.json`]: model('config.json'),
  [`${base}/pytorch_model.bin`]: model('pytorch_model.bin'),
  [`${purposeBase}/vocab.txt`]: purposeModel('vocab.txt'),
  [`${purposeBase}/config.json`]: purposeModel('config.json'),
  [`${purposeBase}/pytorch_model.bin`]: purposeModel('pytorch_model.bin'),
};
// The published model was trained on the first 240 MiB of phase 1, which is enough.
const firstBytes = { 'llmail_phase1.json': 251_842_560 };

for (const [name, url] of Object.entries(files)) {
  const target = join(out, name);
  if (existsSync(target)) {
    console.log('have', name);
    continue;
  }
  const limit = firstBytes[name];
  const res = await fetch(url, limit ? { headers: { Range: `bytes=0-${limit - 1}` } } : {});
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (url.endsWith('.parquet') || url.endsWith('.csv')) {
    const rows = url.endsWith('.csv')
      ? parse(Buffer.from(data), { columns: true, relax_quotes: true })
      : await parquetReadObjects({ file: data.buffer, compressors });
    writeFileSync(target, JSON.stringify(rows, (_, v) => (typeof v === 'bigint' ? Number(v) : v)));
  } else {
    writeFileSync(target, data);
  }
  console.log('got', name);
}

// Searches and products of a shop. 48,000 rows are enough, so only their three columns are read.
const products = join(out, 'esci_us.json');
if (existsSync(products)) {
  console.log('have esci_us.json');
} else {
  const rows = [];
  const columns = ['query', 'product_locale', 'esci_label', 'product_title'];
  for (const part of ['00000-of-00011-2d36455632bef8a2', '00002-of-00011-71f741fdff9a6f54']) {
    const file = await asyncBufferFromUrl({
      url: hf('datasets/tasksource/esci', '8113b17a5d4099e20243282c926f1bc1a08a4d13', `data/train-${part}.parquet`),
    });
    const metadata = await parquetMetadataAsync(file);
    for (let i = 0; i < 24; i += 1) {
      const rowStart = 1000 * Math.floor((i * metadata.row_groups.length) / 24);
      rows.push(...(await parquetReadObjects({ file, metadata, columns, rowStart, rowEnd: rowStart + 1000 })));
    }
  }
  const american = rows.filter((r) => r.product_locale === 'us' && r.query && r.product_title);
  writeFileSync(products, JSON.stringify(american.map((r) => [r.query, r.product_title, r.esci_label])));
  console.log('got esci_us.json');
}
