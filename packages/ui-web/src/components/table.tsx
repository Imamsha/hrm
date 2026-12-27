import * as React from 'react';
import { cn } from '../lib/cn.js';

/**
 * Plain table for short, read-only lists (use `DataTable` for sorting and paging). Keeps readable
 * column widths and scrolls sideways inside its own box on narrow screens; the box can be reached
 * and scrolled with the keyboard whenever there is something to scroll.
 */
export function Table({ className, 'aria-label': label, ...props }: React.ComponentProps<'table'>) {
  const box = React.useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = React.useState(false);
  React.useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setScrolls(el.scrollWidth > el.clientWidth + 1);
    });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div
      ref={box}
      data-slot="table-scroll"
      {...(scrolls
        ? { role: 'region', tabIndex: 0, 'aria-label': `${label ?? 'Table'} (scrolls sideways)` }
        : {})}
      className="w-full overflow-x-auto focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
    >
      <table
        className={cn(
          'w-full min-w-xl [&_.text-right]:whitespace-nowrap [&_td]:min-w-28 [&_td+td]:pl-3 [&_th+th]:pl-3 [&_th]:whitespace-nowrap',
          className,
        )}
        aria-label={label}
        {...props}
      />
    </div>
  );
}
