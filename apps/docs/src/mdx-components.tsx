import type { MDXComponents } from 'mdx/types';
import { Anchor, Contract, InlineCode, Note, Step, Steps, Table, Tx } from '@/components/doc/blocks';
import { Code } from '@/components/doc/Code';
import { ConfigBuilder } from '@/components/doc/ConfigBuilder';
import { Errors } from '@/components/doc/Errors';
import { PaymentCheck } from '@/components/doc/PaymentCheck';
import { Proofs } from '@/components/doc/Proofs';
import { SentenceLab } from '@/components/doc/SentenceLab';
import { Tab, Tabs } from '@/components/doc/Tabs';

const components: MDXComponents = {
  a: Anchor,
  code: InlineCode,
  pre: Code,
  table: Table,
  ConfigBuilder,
  Contract,
  Errors,
  Note,
  PaymentCheck,
  Proofs,
  SentenceLab,
  Step,
  Steps,
  Tab,
  Tabs,
  Tx,
};

export const useMDXComponents = (): MDXComponents => components;
