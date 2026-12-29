'use client';

import { useRef, type ComponentProps } from 'react';
import { CopyButton } from '@/components/CopyButton';

const LANGUAGES: Record<string, string> = {
  ts: 'TypeScript',
  json: 'JSON',
  bash: 'Terminal',
  toml: 'TOML',
  rust: 'Rust',
};

type Props = ComponentProps<'pre'> & { 'data-title'?: string; 'data-language'?: string };

/** A block of code with its name and a button that copies it. */
export function Code({ 'data-title': title, 'data-language': language, className, style, ...pre }: Props) {
  const element = useRef<HTMLPreElement>(null);
  const name = title ?? LANGUAGES[language ?? ''];
  // Commands and sentences are single lines, so nothing is lost when they wrap.
  const wraps = language === 'bash' || language === 'text';
  return (
    <figure
      className={`code relative overflow-hidden rounded-lg border border-line bg-panel ${wraps ? 'wraps' : ''} ${
        name ? '' : 'unnamed'
      }`}
    >
      {name && (
        <figcaption className="flex h-11 items-center border-b border-line pl-[18px] pr-14 text-[13px] text-muted">
          {title ? <span className="truncate font-mono text-[12.5px] text-silver">{title}</span> : name}
        </figcaption>
      )}
      <CopyButton
        compact
        label="Copy the code"
        text={() => element.current?.textContent?.trimEnd() ?? ''}
        className={`absolute right-1.5 h-8 w-8 rounded text-muted hover:text-white ${name ? 'top-1.5' : 'top-2 bg-panel'}`}
      />
      <pre {...pre} ref={element} tabIndex={0} />
    </figure>
  );
}
