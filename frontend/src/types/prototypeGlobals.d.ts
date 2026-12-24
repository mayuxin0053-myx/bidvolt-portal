export interface BVStationSpec {
  id: 'mini' | 'pro';
  name: string;
  size: [number, number, number];
  storage: string;
  capacity: string;
  team: string;
  tagline?: string;
}

export interface BVBoxAssetsMap {
  miniFront: string;
  miniBack: string;
  proFront: string;
  proBack: string;
  miniFrontModal: string;
  proFrontModal: string;
  supportQr: string;
  glbSlots: { mini: string; pro: string };
  glbContract: Record<string, unknown>;
  hotline: string;
  disclaimer: string;
}

export interface BVProductShotsMap {
  step1: string;
  step2: string;
  step3: string;
  step4: string;
}

export interface BVBox3DHandle {
  setView?: (view: 'front' | 'back' | '3d') => void;
  destroy?: () => void;
  dispose?: () => void;
  cleanup?: () => void;
}

declare global {
  interface Window {
    BVBoxAssets?: BVBoxAssetsMap;
    BVProductShots?: BVProductShotsMap;
    BVStationSpecs?: {
      mini: BVStationSpec;
      pro: BVStationSpec;
    };
    BVBox3D?: {
      mount: (
        stageEl: HTMLElement,
        opts?: {
          initialModel?: 'both' | 'mini' | 'pro';
          theme?: 'dark' | 'light';
          compact?: boolean;
          onViewChange?: (view: 'front' | 'back' | '3d') => void;
        },
      ) => BVBox3DHandle | (() => void) | undefined;
    };
    BVBuyModal?: {
      open: (defaultModel?: 'both' | 'mini' | 'pro', plan?: 'api' | 'local') => void;
      close?: () => void;
    };
    BVVideoModal?: {
      open: (startChapter?: number) => void;
      close?: () => void;
    };
  }
}

export {};
