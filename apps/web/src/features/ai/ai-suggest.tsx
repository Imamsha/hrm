/** Shared UI for AI suggestions inside the modules (Phase 12b, ADR-021). */
import { Alert, Button } from '@hrm/ui-web';
import { Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';

export function AiButton({
  children,
  pending,
  onClick,
  size = 'sm',
}: {
  children: ReactNode;
  pending: boolean;
  onClick: () => void;
  size?: 'xs' | 'sm';
}) {
  return (
    <Button type="button" size={size} variant="outline" disabled={pending} onClick={onClick}>
      <Sparkles className="size-3.5" /> {pending ? 'Working…' : children}
    </Button>
  );
}

/** Frame for a suggestion: says it is AI output to check, with the error if any. */
export function AiPanel({
  title,
  model,
  error,
  onDismiss,
  children,
}: {
  title: string;
  model?: string;
  error?: string | null;
  onDismiss?: () => void;
  children?: ReactNode;
}) {
  if (error) return <Alert tone="destructive">{error}</Alert>;
  if (!children) return null;
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-2 rounded-md border border-dashed border-primary/40 bg-primary/5 p-3 text-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1 font-medium">
          <Sparkles className="size-3.5" /> {title}
        </p>
        {onDismiss ? (
          <Button type="button" size="xs" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        ) : null}
      </div>
      {children}
      <p className="text-xs text-muted-foreground">
        AI suggestion{model ? ` (${model})` : ''}. Check it before you use it — nothing is saved
        until you save.
      </p>
    </section>
  );
}

export function BulletList({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <ul className="list-disc pl-5">
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
    </div>
  );
}
