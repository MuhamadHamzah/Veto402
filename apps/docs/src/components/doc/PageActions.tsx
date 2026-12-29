import { FileText } from 'lucide-react';
import { CopyButton } from '@/components/CopyButton';

const action = 'inline-flex items-center gap-2 text-sm text-muted transition-colors hover:text-white';

/** The page as Markdown, to hand it to an AI assistant. */
export function PageActions({ slug, markdown }: { slug: string; markdown: string }) {
  return (
    <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2">
      <CopyButton text={markdown} label="Copy for your AI" className="text-sm text-muted hover:text-white" />
      <a href={`/${slug}.md`} className={action}>
        <FileText className="h-4 w-4" />
        View as Markdown
      </a>
    </div>
  );
}
