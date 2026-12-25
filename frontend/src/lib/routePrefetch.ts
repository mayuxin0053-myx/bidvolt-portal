import { fetchPortalNotices, type NoticeListQuery } from '../api/portal';
import type { NoticeListResponse, NoticeSummary, PortalRoute } from '../types/api';

export interface NoticesSnapshot {
  items: NoticeSummary[];
  total: number;
  totalPages: number;
  noticeTypes: string[];
  updatedAt: number;
}

const ROUTE_SPATIAL_ORDER: Record<PortalRoute, number> = {
  home: 0,
  notices: 1,
  notice_detail: 1.5,
  product: 2,
  support: 3,
  workbench: 4,
  download_extract: 5,
};

/**
 * Computes spatial direction (+1 rightward, -1 leftward) matching the physical
 * left-to-right order of tabs in the floating Liquid Glass navbar.
 */
export function resolveRouteDirection(fromRoute: PortalRoute, toRoute: PortalRoute): 1 | -1 | 0 {
  if (fromRoute === toRoute) return 0;
  const a = ROUTE_SPATIAL_ORDER[fromRoute] ?? 0;
  const b = ROUTE_SPATIAL_ORDER[toRoute] ?? 0;
  return b >= a ? 1 : -1;
}

const noticesSnapshotMap = new Map<string, NoticesSnapshot>();
const noticesInFlightMap = new Map<string, Promise<NoticeListResponse>>();

function buildNoticesCacheKey(query: NoticeListQuery = {}): string {
  const page = query.page ?? 1;
  const perPage = query.per_page ?? 20;
  const keyword = (query.keyword ?? '').trim();
  const noticeType = query.notice_type ?? '';
  const purchaseType = query.purchase_type ?? '';
  const status = query.status ?? '';
  const docType = query.doc_type ?? '';
  return `${page}|${perPage}|${keyword}|${noticeType}|${purchaseType}|${status}|${docType}`;
}

export function readNoticesSnapshot(query: NoticeListQuery = {}): NoticesSnapshot | null {
  return noticesSnapshotMap.get(buildNoticesCacheKey(query)) ?? null;
}

export async function fetchNoticesWithSWR(query: NoticeListQuery = {}): Promise<NoticeListResponse> {
  const key = buildNoticesCacheKey(query);
  let pending = noticesInFlightMap.get(key);
  if (!pending) {
    pending = fetchPortalNotices(query)
      .then((res) => {
        const prev = noticesSnapshotMap.get(key);
        noticesSnapshotMap.set(key, {
          items: res.items || [],
          total: res.total || 0,
          totalPages: Math.max(1, res.total_pages || 1),
          noticeTypes:
            res.notice_types && res.notice_types.length > 0
              ? res.notice_types
              : prev?.noticeTypes || ['招标公告'],
          updatedAt: Date.now(),
        });
        return res;
      })
      .finally(() => {
        noticesInFlightMap.delete(key);
      });
    noticesInFlightMap.set(key, pending);
  }
  return pending;
}

export function warmDefaultNotices(): void {
  const defaultQuery: NoticeListQuery = { page: 1, per_page: 20, keyword: '' };
  const snap = readNoticesSnapshot(defaultQuery);
  if (snap && Date.now() - snap.updatedAt < 45_000) return;
  void fetchNoticesWithSWR(defaultQuery).catch(() => {});
}

const PRODUCT_STAGE_IMAGES = [
  '/assets/step1.webp',
  '/assets/step2.webp',
  '/assets/step3.webp',
  '/assets/step4.webp',
];
let productImagesWarmed = false;

export function warmProductAssets(onlyHero = false): void {
  if (typeof window === 'undefined') return;
  if (productImagesWarmed && !onlyHero) return;
  const targets = onlyHero ? PRODUCT_STAGE_IMAGES.slice(0, 1) : PRODUCT_STAGE_IMAGES;
  if (!onlyHero) productImagesWarmed = true;

  for (const src of targets) {
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
    if (typeof img.decode === 'function') {
      void img.decode().catch(() => {});
    }
  }
}

export function warmRouteOnIntent(route: PortalRoute): void {
  if (route === 'notices') {
    warmDefaultNotices();
  } else if (route === 'product') {
    warmProductAssets(false);
  }
}

export function scheduleIdlePortalWarmup(): () => void {
  if (typeof window === 'undefined') return () => {};
  let cancelled = false;
  let idleId = 0;
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };

  const run = () => {
    if (cancelled) return;
    warmDefaultNotices();
    warmProductAssets(true);
  };

  const timer = window.setTimeout(() => {
    if (cancelled) return;
    if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(run, { timeout: 1500 });
    } else {
      run();
    }
  }, 850);

  return () => {
    cancelled = true;
    window.clearTimeout(timer);
    if (idleId && typeof win.cancelIdleCallback === 'function') {
      win.cancelIdleCallback(idleId);
    }
  };
}
