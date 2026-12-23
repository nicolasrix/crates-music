// Tiny URL-driven router. Multiple components can call useRoute() — they
// all subscribe to the same external store, so navigate() re-renders every
// consumer. The earlier single-`setter` design only updated whichever
// component mounted last, leaving the others stale.

import { AnchorHTMLAttributes, ReactNode, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { changeShelf } from "./motion/changeShelf";
import { travel } from "./motion/travel";

const subscribers = new Set<() => void>();

// Snapshot is pathname + search so navigating between /search?q=a and
// /search?q=b re-renders consumers. We return a string (not an object)
// so React's referential bail-out check works without memoization.
function getSnapshot(): string {
  return held ?? address();
}

const address = () => location.pathname + location.search;

/** The address being left, while the browser takes its picture of the page:
 *  the URL has already changed, but the old page has to stay up until then. */
let held: string | null = null;
let shown = "";

function subscribe(cb: () => void): () => void {
  if (subscribers.size === 0) {
    shown = address();
    window.addEventListener("popstate", onPop);
  }
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
    if (subscribers.size === 0) window.removeEventListener("popstate", onPop);
  };
}

function notify() {
  held = null;
  shown = address();
  for (const cb of [...subscribers]) cb();
}

function onPop(e: PopStateEvent) {
  // Redirects announce themselves with an event of their own, and a back
  // swipe has already been animated by the browser.
  if (!e.isTrusted || e.hasUAVisualTransition) notify();
  else changePage(held ?? shown);
}

function changePage(from: string, origin?: Element | null) {
  const samePage = from.split("?")[0] === location.pathname;
  if (samePage && location.pathname !== "/") {
    notify();
    return;
  }
  held = from;
  if (samePage) {
    changeShelf(() => flushSync(notify));
    return;
  }
  travel({
    from,
    to: location.pathname,
    origin: origin ?? null,
    update: () => flushSync(notify),
  });
}

/** `origin` is what was clicked; its cover is the one that travels. */
export function navigate(to: string, origin?: Element | null) {
  const from = held ?? address();
  history.pushState(null, "", to);
  changePage(from, origin);
}

export function useRoute(): {
  path: string;
  search: string;
  pathname: string;
  navigate: typeof navigate;
} {
  const full = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const qIdx = full.indexOf("?");
  const pathname = qIdx === -1 ? full : full.slice(0, qIdx);
  const search = qIdx === -1 ? "" : full.slice(qIdx);
  // `path` kept for back-compat with existing callers (App.tsx route matcher,
  // Sidebar.isActive). New code should prefer `pathname` + `search`.
  return { path: pathname, pathname, search, navigate };
}

export function Link({
  to,
  children,
  className,
  ...rest
}: {
  to: string;
  children: ReactNode;
  className?: string;
  /** Extra attributes, `data-*` included. */
  [data: `data-${string}`]: string | undefined;
} & Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  "href" | "className" | "onClick"
>) {
  // `...rest` is spread first so the router's own href/className/onClick
  // always win — callers can attach extra handlers (e.g. drag-and-drop drop
  // zones) but can't override navigation. onClick is excluded from the props
  // type for the same reason.
  return (
    <a
      {...rest}
      href={to}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(to, e.currentTarget);
      }}
    >
      {children}
    </a>
  );
}
