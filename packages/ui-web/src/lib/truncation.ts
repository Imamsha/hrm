import * as React from 'react';

/**
 * Shows the full value as a tooltip wherever text is cut off (`truncate`, `line-clamp-*`), for the
 * whole app from one listener. Titles set by a component are left alone. Screen readers always get
 * the full text, because truncation is only visual.
 */
export function useTruncationTitles(): void {
  React.useEffect(() => {
    const show = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      const el = target?.closest<HTMLElement>('.truncate, [class*="line-clamp-"]');
      if (!el || (el.title && !el.dataset.fullText)) return;
      const cut = el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1;
      if (cut) {
        el.title = el.textContent;
        el.dataset.fullText = 'true';
      } else if (el.dataset.fullText) {
        el.removeAttribute('title');
        delete el.dataset.fullText;
      }
    };
    document.addEventListener('mouseover', show);
    return () => {
      document.removeEventListener('mouseover', show);
    };
  }, []);
}
