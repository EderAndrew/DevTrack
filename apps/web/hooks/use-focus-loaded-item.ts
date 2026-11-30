"use client";

import { useEffect, useRef } from "react";

/**
 * "Carregar mais" leaves the page on its last page, which would drop the keyboard and screen reader focus to the page's
 * start. Once the next page is on screen, the focus goes to its first item instead: the element marked
 * `data-load-item="<index>"` inside `container` (made focusable with `tabindex="-1"`, so Tab goes on to its links).
 * `count` is the number of items on screen.
 */
export function useFocusLoadedItem<T extends HTMLElement>(count: number) {
  const container = useRef<T>(null);
  const from = useRef<number | null>(null);

  useEffect(() => {
    const index = from.current;
    if (index === null || count <= index || !container.current) return;
    from.current = null;
    const marked = Array.from(container.current.querySelectorAll<HTMLElement>(`[data-load-item="${index}"]`));
    // The Histórico renders the table and the phone cards; only the one on screen has boxes (jsdom has none: the first).
    const item = marked.find((element) => element.getClientRects().length > 0) ?? marked[0];
    if (!item) return;
    item.tabIndex = -1;
    item.focus();
  }, [count]);

  return {
    container,
    /** Asks for the next page and moves the focus once it is on screen; a failed request moves nothing. */
    loadMore: (fetchNextPage: () => Promise<{ isError: boolean }>) => {
      from.current = count;
      void fetchNextPage().then((result) => {
        if (result.isError) from.current = null;
      });
    },
  };
}
