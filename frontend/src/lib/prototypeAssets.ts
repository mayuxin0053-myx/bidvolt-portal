export const logoDataUrl = '/yiju-mark.svg';

/**
 * 初始化原型 3D 工作站展示器（BVBox3D）、视频弹窗（BVVideoModal）与购买咨询弹窗（BVBuyModal）
 * 所需的静态资源路径（图片已从原型完整提取至 public/assets/，避免将 1.3MB Base64 混入 JS）。
 */
export function initPrototypeAssets(): void {
  if (typeof window === 'undefined') return;

  window.BVBoxAssets = {
    miniFront: '/assets/miniFront.webp',
    miniBack: '/assets/miniBack.webp',
    proFront: '/assets/proFront.webp',
    proBack: '/assets/proBack.webp',
    supportQr: '/assets/supportQr.png',
    glbSlots: {
      mini: 'bidvolt-box-mini.glb',
      pro: 'bidvolt-box-pro.glb',
    },
    glbContract: {
      coord: 'origin:center,up:+Y,front:+Z,unit:m,materials:embedded',
      origin: 'center',
      center: [0, 0, 0],
      up: '+Y',
      front: '+Z',
      unit: 'm',
      units: 'meters',
      materials: 'embedded',
      textures: 'embedded',
      replacement:
        '整机几何中心为原点，内嵌材质及贴图。定版后通过 BVBox3D.registerGlbRenderer 注册本地渲染器，按 glbSlots 装载模型。',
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

