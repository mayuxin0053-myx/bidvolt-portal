import {
  ACESFilmicToneMapping, Box3, CanvasTexture, Color, DirectionalLight, Group, HemisphereLight,
  MathUtils, Mesh, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial,
  OrthographicCamera, PlaneGeometry, PMREMGenerator, Scene, ShaderChunk, Vector3, WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { BVBoxAssetsMap } from '../types/prototypeGlobals';

type Slots = BVBoxAssetsMap['glbSlots'];
type Model = keyof Slots;
type Options = { slots: Slots; invalidate: () => void };
type Frame = {
  ctx: CanvasRenderingContext2D;
  model: Model;
  yaw: number;
  pitch: number;
  width: number;
  height: number;
  scale: number; // CSS pixels per metre, including the current zoom and focus transition
  dpr: number;
};

const nylonIntensity = 0.92;

// A flat lid under an orthographic camera reflects a single direction. Intersect
// the ray with a 25 cm studio sphere so the softboxes fade across the surface.
// The camera stays on +Z with identity rotation while the devices rotate.
const studioReflections = ShaderChunk.envmap_physical_pars_fragment.replace(
  /vec3 reflectVec\s*=\s*reflect\(\s*-\s*viewDir,\s*normal\s*\);/,
  `vec3 ray = reflect( -viewDir, normal );
   vec3 p = cameraPosition - vViewPosition;
   float along = dot(p, ray);
   float distanceToCard = sqrt(max(0.0, 0.25 * 0.25 - dot(p, p) + along * along)) - along;
   vec3 reflectVec = normalize(p + ray * distanceToCard);`,
);

function finishNylon(scene: Group) {
  scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    node.castShadow = node.receiveShadow = true;
    const source = node.material;
    if (!(source instanceof MeshStandardMaterial) || node.name.startsWith('Core_')) return;
    // The enclosure is a multi-primitive group. Power_key also uses shell,
    // and the rear connector plate shares the Mini intake's material name.
    const lid = node.parent?.name === 'Upper_enclosure' || node.name === 'Upper_enclosure';
    const deboss = lid && source.name === 'YIJU deboss';
    const shell = lid && source.name === 'shell';
    const intake = node.name === 'Intake' && ['rib', 'panel'].includes(source.name);
    const base = node.name === 'Base' && source.name === 'base';
    if (!shell && !deboss && !intake && !base) return;

    if (shell) {
      // Bevel normals bleed into the large coplanar triangles on the Mini.
      // Align only upward normals on the lid plane, leaving the recess walls intact.
      const { position, normal } = node.geometry.attributes;
      const top = node.geometry.boundingBox?.max.y;
      for (let i = 0; i < position.count; i++) {
        if (position.getY(i) === top && normal.getY(i) > 0.99) normal.setXYZ(i, 0, 1, 0);
      }
    }

    const nylon = new MeshPhysicalMaterial({
      name: source.name, color: source.color, side: source.side,
      metalness: 0, clearcoat: 0, ior: 1.49, specularIntensity: 0.5,
      roughness: shell ? 0.37 : deboss ? 0.58 : 0.49,
      envMapIntensity: nylonIntensity,
    });
    // Lift the shell from sRGB ~31 to ~39 without tinting the graphite or the shared power key.
    if (shell) nylon.color.multiplyScalar(1.5);
    nylon.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <envmap_physical_pars_fragment>', studioReflections,
      );
    };
    node.material = nylon;
  });
}

// Cache both in-flight requests and parsed geometry across route changes and StrictMode mounts.
const loader = new GLTFLoader();
const models = new Map<string, Promise<Group>>();
function load(url: string) {
  let pending = models.get(url);
  if (!pending) {
    pending = loader.loadAsync(url).then(({ scene }) => {
      // The exports are already in metres, +Y up, +Z front. Their origins are at the feet.
      const center = new Box3().setFromObject(scene).getCenter(new Vector3());
      finishNylon(scene);
      scene.position.sub(center);
      return scene;
    }).catch(error => {
      models.delete(url);
      throw error;
    });
    models.set(url, pending);
  }
  return pending;
}

function createStudio() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!context) return null;
  const renderer = new WebGLRenderer({ canvas, context, antialias: true, alpha: true });
  renderer.setClearColor(0, 0);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 2.18;
  renderer.shadowMap.enabled = true;
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 2);
  camera.position.z = 1;
  const scene = new Scene();
  const key = new DirectionalLight(0xffffff, 1.55);
  key.position.set(-0.4, 0.52, 0.45);
  key.castShadow = true;
  // The 180 mm Pro fits inside this frustum at any yaw and pitch.
  Object.assign(key.shadow.camera, {
    left: -0.14, right: 0.14, top: 0.14, bottom: -0.14, near: 0.5, far: 1.1,
  });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.normalBias = 0.00012;
  key.shadow.radius = 2;
  // A distant fill avoids a concentrated point reflection at low viewing angles.
  const fill = new DirectionalLight(0xffffff, 1.05);
  fill.position.set(0.35, -1.18, 1);
  const rim = new DirectionalLight(0xf8faff, 0.52);
  rim.position.set(0.35, 0.5, -1);
  scene.add(key, fill, rim, new HemisphereLight(0xffffff, 0xc4ccd0, 1.25));
  scene.environmentIntensity = nylonIntensity;

  function environment() {
    const room = new Scene();
    room.background = new Color(0.24, 0.26, 0.28);
    const plane = new PlaneGeometry();
    const cards: MeshBasicMaterial[] = [];
    // Feather every edge into the neutral studio, including the floor bounce.
    const mask = document.createElement('canvas');
    mask.width = mask.height = 128;
    const ctx = mask.getContext('2d')!;
    const ramp = ctx.createRadialGradient(64, 64, 12, 64, 64, 64);
    ramp.addColorStop(0, '#fff');
    ramp.addColorStop(1, '#fff0');
    ctx.fillStyle = ramp;
    ctx.fillRect(0, 0, mask.width, mask.height);
    const diffuser = new CanvasTexture(mask);
    function panel(x: number, y: number, z: number, w: number, h: number, tint: number, power: number) {
      const material = new MeshBasicMaterial({
        color: new Color(tint).multiplyScalar(power), map: diffuser, transparent: true, depthWrite: false,
      });
      cards.push(material);
      const card = new Mesh(plane, material);
      card.position.set(x, y, z);
      card.scale.set(w, h, 1);
      card.lookAt(0, 0, 0);
      room.add(card);
      return card;
    }
    panel(-0.28, 3, -4, 4.3, 9, 0xfafcff, 1.05).rotateZ(0.32);
    panel(-3.5, -1.05, 3.4, 5, 7, 0xffffff, 0.8);
    panel(-4, 0.1, -2.7, 8, 8, 0xf8fbff, 0.64);
    panel(4, 0.2, 1, 7, 8, 0xf8fbff, 0.58);
    panel(0, -4, -1, 10, 10, 0xf8fbff, 0.6);
    const pmrem = new PMREMGenerator(renderer);
    try {
      return pmrem.fromScene(room, 0.05);
    } finally {
      pmrem.dispose();
      plane.dispose();
      diffuser.dispose();
      cards.forEach(material => material.dispose());
    }
  }
  let map: ReturnType<typeof environment> | undefined;
  const viewers = new Set<() => void>();
  const refresh = () => viewers.forEach(invalidate => invalidate());
  canvas.addEventListener('webglcontextlost', refresh);
  canvas.addEventListener('webglcontextrestored', () => {
    map?.dispose();
    map = undefined;
    refresh();
  });

  return {
    viewers,
    context,
    draw(object: Group, box: Box3, frame: Frame, target: CanvasRenderingContext2D) {
      map ??= environment();
      scene.environment = map.texture;
      const { scale, dpr, width, height } = frame;
      const w = Math.ceil(width * dpr), h = Math.ceil(height * dpr);
      // Grow the backing store in blocks. Alternating between two devices must not
      // resize the WebGL drawing buffer on every pass.
      if (w > canvas.width || h > canvas.height) {
        renderer.setSize(Math.max(canvas.width, Math.ceil(w / 128) * 128),
          Math.max(canvas.height, Math.ceil(h / 128) * 128), false);
      }
      renderer.setViewport(0, 0, w, h);
      const cx = (box.min.x + box.max.x) / 2, cy = (box.min.y + box.max.y) / 2;
      camera.left = cx - width / (2 * scale);
      camera.right = cx + width / (2 * scale);
      camera.top = cy + height / (2 * scale);
      camera.bottom = cy - height / (2 * scale);
      camera.updateProjectionMatrix();
      scene.add(object);
      try {
        renderer.render(scene, camera);
      } finally {
        scene.remove(object);
      }
      const buffer = target.canvas;
      if (buffer.width < w) buffer.width = canvas.width;
      if (buffer.height < h) buffer.height = canvas.height;
      // Downsampling can sample past a shrinking frame into the previous pose.
      target.clearRect(0, 0, buffer.width, buffer.height);
      target.drawImage(canvas, 0, canvas.height - h, w, h, 0, 0, w, h);
    },
    dispose() {
      map?.dispose();
      key.shadow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

let studio: ReturnType<typeof createStudio> = null;
let releaseTimer: number | undefined;

function createViewer({ slots, invalidate }: Options) {
  const shared = studio ??= createStudio();
  if (!shared) return null;
  window.clearTimeout(releaseTimer);
  shared.viewers.add(invalidate);
  let destroyed = false;

  function device(url: string) {
    const object = new Group();
    const box = new Box3();
    const buffer = document.createElement('canvas').getContext('2d')!;
    let yaw = NaN, pitch = NaN, resolution = 0;
    load(url).then(model => {
      if (destroyed) return;
      object.add(model.clone());
      invalidate();
    }).catch(error => {
      if (!destroyed) console.warn('模型未能加载，保留交互示意', url, error);
    });
    return {
      measure(y: number, p: number) {
        if (!object.children.length || shared!.context.isContextLost()) return;
        if (yaw !== y || pitch !== p) {
          yaw = y;
          pitch = p;
          object.rotation.set(MathUtils.degToRad(p), MathUtils.degToRad(y), 0, 'XYZ');
          // Exact projected extrema include the curved rims, inset base and feet.
          box.setFromObject(object, true);
          resolution = 0;
        }
        return { width: box.max.x - box.min.x, height: box.max.y - box.min.y };
      },
      render(frame: Frame) {
        if (!this.measure(frame.yaw, frame.pitch)) return false;
        const { ctx, width, height, dpr, scale } = frame;
        // A drag only redraws the moving device. Its neighbour reuses the last frame.
        if (resolution !== scale * dpr) {
          shared!.draw(object, box, frame, buffer);
          resolution = scale * dpr;
        }
        ctx.drawImage(buffer.canvas, 0, 0, Math.ceil(width * dpr), Math.ceil(height * dpr),
          0, 0, width, height);
        return true;
      },
    };
  }

  // A comparison card only needs its own model and frame buffer.
  const devices: Partial<Record<Model, ReturnType<typeof device>>> = {};
  const getDevice = (id: Model) => devices[id] ??= device(slots[id]);
  return {
    measure: (model: Model, yaw: number, pitch: number) => getDevice(model).measure(yaw, pitch),
    render: (frame: Frame) => !destroyed && getDevice(frame.model).render(frame),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      shared.viewers.delete(invalidate);
      if (shared.viewers.size) return;
      // React can immediately remount the same viewer. Retire the GPU only when idle.
      releaseTimer = window.setTimeout(() => {
        if (studio === shared && !shared.viewers.size) {
          shared.dispose();
          studio = null;
        }
      }, 3000);
    },
  };
}

type ViewerRegistry = { registerGlbRenderer(factory: typeof createViewer): void };
const viewer = window.BVBox3D as (Window['BVBox3D'] & ViewerRegistry);
viewer?.registerGlbRenderer(createViewer);
