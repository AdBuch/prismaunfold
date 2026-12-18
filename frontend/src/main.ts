import { siteFooter, siteHeader } from './components/chrome.ts';
import { ContentError, type ContentService } from './content/content-service.ts';
import { applyMeta } from './lib/meta.ts';
import { matchRoute, paths } from './lib/router.ts';
import { html } from './lib/util.ts';
import { runtime } from './runtime.ts';
import { aboutView, errorView, notFoundView } from './views/about.ts';
import { archiveView } from './views/archive.ts';
import { articleView } from './views/article.ts';
import { authorView } from './views/author.ts';
import { legacyArticlePath } from './views/legacy.ts';
import { magazineView, magazinesView } from './views/magazine.ts';
import { meView } from './views/me.ts';
import { storyView } from './views/story.ts';
import { todayView } from './views/today.ts';
import { dossierView, topicsView } from './views/topics.ts';
import type { ViewResult } from './views/types.ts';
import { worldView } from './views/world.ts';

const LOADING_DELAY_MS = 250;

/**
 * Starts the app with the given content source. The entry points decide which one:
 * `entry-api.ts` reads the pipeline's JSON API, `entry-demo.ts` the fictional fixtures.
 */
export function boot(content: ContentService, options: { demo: boolean }): void {
  runtime.demo = options.demo;
  const app = document.getElementById('app') as HTMLElement;
  const announcer = document.getElementById('announcer') as HTMLElement;
  let renderToken = 0;

  async function resolve(pathname: string, search: URLSearchParams): Promise<ViewResult> {
    const route = matchRoute(pathname);
    switch (route.name) {
      case 'today': return todayView(content, route.date, search);
      case 'article': return articleView(content, route.id);
      case 'world': return worldView(content);
      case 'archive': return archiveView(content);
      case 'story': return storyView(content, route.slug, search);
      case 'topics': return topicsView(content);
      case 'topic': return dossierView(content, route.slug);
      case 'magazine': return magazineView(content, route.slug);
      case 'magazines': return magazinesView(content);
      case 'author': return authorView(content, route.slug);
      case 'me': return meView(content);
      case 'about': return aboutView();
      case 'redirect': return { title: '', nav: '', mode: 'news', body: html``, redirect: route.to + location.search };
      case 'legacyArticle': return { title: '', nav: '', mode: 'news', body: html``, redirect: await legacyArticlePath(content, route.date, route.index) };
      default: return notFoundView(route.path);
    }
  }

  async function render(): Promise<void> {
    const token = ++renderToken;
    // Only show a loading state when loading is slow enough to notice.
    const loading = window.setTimeout(() => {
      if (token !== renderToken) return;
      app.setAttribute('aria-busy', 'true');
      const view = app.querySelector<HTMLElement>('.view');
      if (view) view.classList.add('view--loading');
      else app.innerHTML = '<p class="loading">Loading the edition…</p>';
    }, LOADING_DELAY_MS);

    let view: ViewResult;
    let latestDate: string | undefined;
    try {
      // Section labels are needed by every view, so they load first.
      runtime.sections = (await content.getSiteInfo()).sections;
      view = await resolve(location.pathname, new URLSearchParams(location.search));
      if (view.redirect) { window.clearTimeout(loading); navigate(view.redirect, true); return; }
      const [daily, feed] = await Promise.all([content.listDaily(), content.getLatestEdition()]);
      latestDate = [daily[0]?.date, feed?.date].filter((d): d is string => !!d).sort().pop();
      if (latestDate) knownLatest = latestDate;
    } catch (err) {
      const message = err instanceof ContentError ? err.message : 'An unexpected error occurred.';
      if (!(err instanceof ContentError)) console.error(err);
      view = errorView(message);
    } finally {
      window.clearTimeout(loading);
    }
    if (token !== renderToken) return; // a newer navigation superseded this one

    const paint = () => {
      document.documentElement.dataset['mode'] = view.mode;
      app.removeAttribute('aria-busy');
      app.innerHTML = `${siteHeader(view.nav, latestDate).value}<div class="view">${view.body.value}</div>${siteFooter().value}`;
      applyMeta({ title: view.title, ...view.meta });
      window.scrollTo(0, 0);
      view.mount?.(app);
      announcer.textContent = `${view.title} loaded`;
      app.querySelector<HTMLElement>('#main')?.focus({ preventScroll: true });
    };

    type Transition = { ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void> };
    const doc = document as Document & { startViewTransition?: (cb: () => void) => Transition };
    if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const t = doc.startViewTransition(paint);
      // A newer navigation may skip this transition; that is expected, not an error.
      for (const promise of [t.ready, t.finished, t.updateCallbackDone]) promise.catch(() => undefined);
    } else paint();
  }

  function navigate(path: string, replace = false): void {
    if (path === location.pathname + location.search) { void render(); return; }
    history[replace ? 'replaceState' : 'pushState']({}, '', path);
    void render();
  }

  /** Pull-to-refresh / manual reload: drop cached responses and re-render the current view. */
  function reloadFresh(): void {
    toast('Reloading…');
    content.clearCache?.();
    void render();
  }

  // Pull-to-refresh: a downward pull at the very top reloads the paper from the server.
  let pullStartY: number | null = null;
  document.addEventListener('touchstart', (ev) => {
    if (ev.touches.length === 1 && window.scrollY <= 0) pullStartY = ev.touches[0]?.clientY ?? null;
  }, { passive: true });
  document.addEventListener('touchmove', (ev) => {
    if (pullStartY === null || window.scrollY > 0) return;
    if ((ev.touches[0]?.clientY ?? 0) - pullStartY > 90) {
      pullStartY = null;
      reloadFresh();
    }
  }, { passive: true });
  document.addEventListener('touchend', () => { pullStartY = null; });

  /** Notices a newly published edition while reading and offers to open it. */
  let knownLatest: string | undefined;
  function showFreshBanner(date: string): void {
    let el = document.getElementById('fresh-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'fresh-banner';
      el.className = 'fresh-banner';
      el.setAttribute('role', 'status');
      el.innerHTML = '<button type="button" class="fresh-banner__load" data-fresh-banner>New edition available — open it</button><button type="button" class="fresh-banner__dismiss" data-fresh-dismiss aria-label="Dismiss">×</button>';
      document.body.appendChild(el);
    }
    el.dataset['edition'] = date;
    el.classList.add('fresh-banner--show');
  }
  function hideFreshBanner(): void {
    document.getElementById('fresh-banner')?.classList.remove('fresh-banner--show');
  }
  async function pollFreshness(): Promise<void> {
    if (!content.getLatestDate) return;
    try {
      const latest = await content.getLatestDate();
      if (latest && latest !== knownLatest && knownLatest !== undefined) showFreshBanner(latest);
      if (latest) knownLatest = latest;
    } catch { /* freshness checks never interrupt reading */ }
  }

  // Calm freshness, no continuous polling: check on load, when the tab becomes
  // visible again, on pull-to-refresh, and once shortly after the expected
  // edition time. The delivery time becomes per-reader configurable later.
  const EDITION_TIME = '07:00'; // Europe/Zurich
  const EDITION_TZ = 'Europe/Zurich';
  function nextEditionCheck(now = new Date()): number {
    const [h, m] = EDITION_TIME.split(':').map(Number);
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: EDITION_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(now);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const nowZoned = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    // Check shortly after the edition time; only roll over to tomorrow once that passed.
    const targetToday = Date.UTC(get('year'), get('month') - 1, get('day'), h, m) + 5 * 60_000;
    const diff = targetToday - nowZoned;
    return now.getTime() + diff + (diff > 0 ? 0 : 24 * 3_600_000);
  }
  function scheduleEditionCheck(): void {
    window.setTimeout(() => { void pollFreshness(); scheduleEditionCheck(); }, Math.max(0, nextEditionCheck() - Date.now()));
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void pollFreshness(); });
  scheduleEditionCheck();
  void pollFreshness();

  function toast(message: string): void {
    let el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.add('toast--show');
    window.setTimeout(() => el?.classList.remove('toast--show'), 2600);
  }

  async function share(title: string): Promise<void> {
    const url = new URL(location.pathname + location.search, location.origin).toString();
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
    try {
      if (nav.share) { await nav.share({ title, url }); return; }
    } catch { /* user cancelled the native sheet */ return; }
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied to clipboard');
    } catch {
      window.prompt('Copy this link', url);
    }
  }

  document.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('[data-retry]')) { void render(); return; }
    if (target.closest('[data-fresh-banner]')) {
      const date = document.getElementById('fresh-banner')?.dataset['edition'];
      hideFreshBanner();
      if (date) { content.clearCache?.(); navigate(paths.edition(date)); }
      return;
    }
    if (target.closest('[data-fresh-dismiss]')) { hideFreshBanner(); return; }
    if (target.closest('a.skip')) { ev.preventDefault(); document.getElementById('main')?.focus(); return; }
    const shareBtn = target.closest<HTMLElement>('[data-share]');
    if (shareBtn) { void share(shareBtn.dataset['title'] ?? document.title); return; }
    if (target.closest('[data-top]')) { ev.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    // In-page source references: jump without touching the history, which would re-render.
    const cite = target.closest<HTMLAnchorElement>('a[data-cite]');
    if (cite) {
      ev.preventDefault();
      const entry = document.getElementById(cite.dataset['cite'] ?? '');
      entry?.scrollIntoView({ block: 'center' });
      entry?.querySelector<HTMLElement>('a')?.focus({ preventScroll: true });
      return;
    }
    const a = target.closest<HTMLAnchorElement>('a[data-link]');
    if (!a || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const url = new URL(a.href, location.origin);
    if (url.origin !== location.origin) return;
    ev.preventDefault();
    navigate(url.pathname + url.search);
  });

  document.addEventListener('navigate', ((ev: CustomEvent<string>) => navigate(ev.detail)) as EventListener);
  window.addEventListener('popstate', () => void render());
  void render();
}
