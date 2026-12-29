/** Every TypeScript example of the documentation and the READMEs has to compile against the SDK. */
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { PAGES } from '@/lib/pages';

const DOCS = resolve(import.meta.dirname, '..');
const ROOT = resolve(DOCS, '../..');
const TEXTS = [
  ...PAGES.map(({ slug }) => join(DOCS, 'content', `${slug}.mdx`)),
  ...['README.md', 'packages/sdk/README.md', 'packages/mcp/README.md'].map((file) => join(ROOT, file)),
];

/** What the examples use without explaining it again. */
const GIVEN = `
declare const url: string;
declare const intent: string;
declare const contractId: string;
declare const seed: string;
declare const agentPublicKey: string;
declare const guardPublicKey: string;
declare const shop: string;
declare const limits: import('@veto402/sdk/smart-account').PaymentLimits;
declare const newLimits: import('@veto402/sdk/smart-account').PaymentLimits;
declare const account: import('@veto402/sdk').AgentAccount;
declare const client: import('@veto402/sdk').VetoX402Client;
declare const signer: import('@veto402/sdk').MldsaSigner;
/** Smart Account Kit, which is not a part of Veto402. */
declare const kit: {
  rules: { add(...rule: unknown[]): Promise<unknown> };
  signAndSubmitAdmin(tx: unknown): Promise<unknown>;
};
`;

it('compiles', () => {
  const files = new Map([[join(DOCS, 'tests/given.d.ts').replaceAll('\\', '/'), GIVEN]]);
  for (const path of TEXTS) {
    const page = readFileSync(path, 'utf8');
    const from = relative(ROOT, path).replace(/\W+/g, '-');
    for (const [n, [, code]] of [...page.matchAll(/^ *```ts.*\r?\n([\s\S]*?)^ *```/gm)].entries()) {
      const name = `tests/${from}-${n + 1}.ts`;
      files.set(join(DOCS, name).replaceAll('\\', '/'), `${code}\nexport {};\n`);
    }
  }
  expect(files.size).toBeGreaterThan(15);

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
    types: ['node'],
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (name) => files.has(name) || fileExists(name);
  host.readFile = (name) => files.get(name) ?? readFile(name);
  host.getSourceFile = (name, ...rest) => {
    const text = files.get(name);
    return text === undefined ? getSourceFile(name, ...rest) : ts.createSourceFile(name, text, ts.ScriptTarget.ES2022);
  };
  const program = ts.createProgram([...files.keys()], options, host);
  const problems = ts.getPreEmitDiagnostics(program).map(({ file, start, messageText }) => {
    const line = file && start !== undefined ? file.getLineAndCharacterOfPosition(start).line + 1 : 0;
    return `${file?.fileName.split('/').at(-1)}:${line} ${ts.flattenDiagnosticMessageText(messageText, ' ')}`;
  });
  expect(problems).toEqual([]);
});
