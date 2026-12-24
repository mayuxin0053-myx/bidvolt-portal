export const logoDataUrl = '/yiju-mark.svg';

/**
 * 初始化原型 3D 工作站展示器（BVBox3D）、视频弹窗（BVVideoModal）与购买咨询弹窗（BVBuyModal）
 * 所需的静态资源路径。石墨黑尼龙机身的正面和背面图均由本站 3D 渲染器生成。
 * GLB 保留内嵌材质与内部示意件，渲染时仅调整尼龙外壳、风口、底座和浅凹标的光泽。
 */
export function initPrototypeAssets(): void {
  if (typeof window === 'undefined') return;

  window.BVBoxAssets = {
    miniFront: '/assets/miniFront.webp',
    miniBack: '/assets/miniBack.webp',
    proFront: '/assets/proFront.webp',
    proBack: '/assets/proBack.webp',
    // Transparent cutouts are limited to the purchase dialog so the original
    // product photography remains unchanged everywhere else.
    miniFrontModal: '/assets/miniFrontModal.webp',
    proFrontModal: '/assets/proFrontModal.webp',
    supportQr: '/assets/supportQr.png',
    glbSlots: {
      mini: '/models/bidvolt-box-mini.glb',
      pro: '/models/bidvolt-box-pro.glb',
    },
    glbContract: {
      coord: 'origin:bottom-center,up:+Y,front:+Z,unit:m,materials:embedded',
      origin: 'bottom-center',
      center: [0, 0, 0],
      up: '+Y',
      front: '+Z',
      unit: 'm',
      units: 'meters',
      materials: 'embedded',
      textures: 'embedded',
      replacement:
        '底面中心为原点，保留内嵌 PBR 材质、YIJU 浅凹横标与内部示意件。通过 BVBox3D.registerGlbRenderer 注册本地渲染器，按 glbSlots 装载模型。',
    },
    hotline: '15312065105',
    disclaimer: '',
  };

  window.BVProductShots = {
    step1: '/assets/step1.webp',
    step2: '/assets/step2.webp',
    step3: '/assets/step3.webp',
    step4: '/assets/step4.webp',
  };
}

initPrototypeAssets();

