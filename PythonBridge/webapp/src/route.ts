import {useEffect, useState} from 'react';

/** Workbench addresses: /workbench/<page>/<record>, e.g. /workbench/opportunities/OPP-2026-10373 or
 * /workbench/recipe-sheets/RCP-0000027820. They can be bookmarked, shared and refreshed (the API serves
 * index.html for them), and the browser's Back/Forward move between them. */
export type Route = {page: string; record: string | null};

// Matches `base` in vite.config.ts and the API mount (/workbench).
const BASE = '/workbench/';
const CHANGED = 'bridge:route';

export function readRoute(): Route {
  const path = window.location.pathname;
  const rest = path.startsWith(BASE) ? path.slice(BASE.length) : '';
  const [page = '', record = ''] = rest.split('/').map(part => decodeURIComponent(part));
  return {page, record: record || null};
}

export function routeUrl({page, record}: Route) {
  return BASE + (page ? encodeURIComponent(page) + (record ? '/' + encodeURIComponent(record) : '') : '');
}

/** Moves the address to a route. Replace is used for corrections that should not add a Back step. */
export function goTo(route: Route, replace = false) {
  const url = routeUrl(route) + window.location.search;
  if (url === window.location.pathname + window.location.search) return;
  window.history[replace ? 'replaceState' : 'pushState'](null, '', url);
  window.dispatchEvent(new Event(CHANGED));
}

/** The current route, updated on Back/Forward and on goTo. */
export function useRoute() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const update = () => setRoute(readRoute());
    window.addEventListener('popstate', update);
    window.addEventListener(CHANGED, update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener(CHANGED, update);
    };
  }, []);
  return route;
}

/** Packaging Config numbers are 'PKC-' plus the zero-padded ID. */
export const configNumber = (id: number) => 'PKC-' + String(id).padStart(10, '0');
export const configIdFrom = (record: string | null) => {
  const id = record ? Number(record.replace(/^PKC-/i, '')) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** Recipe sheet numbers are 'RCP-' plus the zero-padded ID. */
export const sheetNumber = (id: number) => 'RCP-' + String(id).padStart(10, '0');
export const sheetIdFrom = (record: string | null) => {
  const id = record ? Number(record.replace(/^RCP-/i, '')) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
