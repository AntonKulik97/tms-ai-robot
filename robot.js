import * as THREE from 'https://unpkg.com/three@0.160.0/build/three.module.js';
import { GLTFLoader } from 'https://unpkg.com/three@0.160.0/examples/jsm/loaders/GLTFLoader.js';
import { EffectComposer } from 'https://unpkg.com/three@0.160.0/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'https://unpkg.com/three@0.160.0/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'https://unpkg.com/three@0.160.0/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'https://unpkg.com/three@0.160.0/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'https://unpkg.com/three@0.160.0/examples/jsm/postprocessing/OutputPass.js';
import { FXAAShader } from 'https://unpkg.com/three@0.160.0/examples/jsm/shaders/FXAAShader.js';
import { RGBELoader } from 'https://unpkg.com/three@0.160.0/examples/jsm/loaders/RGBELoader.js';
import { RoomEnvironment } from 'https://unpkg.com/three@0.160.0/examples/jsm/environments/RoomEnvironment.js';

const BLOOM_LAYER = 1;
const bloomLayer = new THREE.Layers();
bloomLayer.set(BLOOM_LAYER);
const darkMaterial = new THREE.MeshBasicMaterial({ color: 'black' });

const ColorGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    saturation: { value: 1.0 },
    contrast: { value: 1.0 },
    brightness: { value: 1.0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float saturation;
    uniform float contrast;
    uniform float brightness;
    varying vec2 vUv;

    void main() {
      vec4 color = texture2D(tDiffuse, vUv);
      color.rgb *= brightness;
      color.rgb = (color.rgb - 0.5) * contrast + 0.5;
      float luma = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
      color.rgb = mix(vec3(luma), color.rgb, saturation);
      gl_FragColor = color;
    }
  `,
};

class RoboViewer {
  constructor(container, options = {}) {
    this.container = container;
    this.options = {
      // --- Указать путь до модели: например ./folder_name/robot.glb ---
      modelPath: 'https://cdn.jsdelivr.net/gh/AntonKulik97/tms-ai-robot@main/robot.glb',
      modelScale: 1,
      modelPosition: { x: 0, y: 0, z: -4 },
      autoCenter: true,
      centerOnHead: true,

      headName: 'Head',
      followMouse: true,
      slowDrift: true,
      lerpFactor: 0.08,
      maxAngleY: Math.PI / 3,
      maxAngleX: Math.PI / 6,

      glowRules: [],

      hdriPath: null,
      hdriAsBackground: false,
      useRoomEnvironment: true,
      envMapIntensity: 1.3,

      bloomStrength: 1.2,
      bloomRadius: 0.6,
      bloomThreshold: 0,
      exposure: 1.0,
      transparentBackground: true,

      msaaSamples: 8,        
      useFXAA: true,         
      maxPixelRatio: 2,     

      saturation: 1.25,
      contrast: 1.08,
      brightness: 1.0,

      ...options,
    };

    this.head = null;
    this.headInitialRotation = null;
    this.targetRotation = { x: 0, y: 0 };
    this.mouse = { x: 0, y: 0 };
    this.clock = new THREE.Clock();
    this.materialsBackup = {};
    this.glowMeshes = [];

    this.initScene();
    this.initEnvironment();
    this.initSelectiveBloom();
    this.loadModel();
    this.bindEvents();
    this.animate();
  }

  initScene() {
    const { clientWidth: w, clientHeight: h } = this.container;
    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(35, w / h, 0.5, 50);
    this.camera.position.set(0, 0, 4);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: this.options.transparentBackground,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.options.maxPixelRatio));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this.options.exposure;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    if (this.options.transparentBackground) {
      this.renderer.setClearColor(0x000000, 0);
    }

    const canvas = this.renderer.domElement;
    canvas.style.cursor = 'inherit';
    canvas.style.display = 'block';
    canvas.style.background = 'transparent';
    this.container.appendChild(canvas);

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader();

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.2);
    keyLight.position.set(3, 5, 4);
    this.scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0x88aaff, 0.4);
    fillLight.position.set(-3, 2, -2);
    this.scene.add(fillLight);
  }

  initEnvironment() {
    const { hdriPath, hdriAsBackground, useRoomEnvironment } = this.options;

    if (hdriPath) {
      new RGBELoader().load(
        hdriPath,
        (hdrTexture) => {
          const envMap = this.pmremGenerator.fromEquirectangular(hdrTexture).texture;
          this.scene.environment = envMap;
          if (hdriAsBackground) this.scene.background = envMap;
          hdrTexture.dispose();
          this.pmremGenerator.dispose();
          console.log('🌅 HDRI загружен:', hdriPath);
          this.refreshEnvMapIntensity();
        },
        undefined,
        (err) => {
          console.error('⚠️ Ошибка загрузки HDRI:', err);
          this.applyRoomEnvironment();
        }
      );
    } else if (useRoomEnvironment) {
      this.applyRoomEnvironment();
    }
  }

  applyRoomEnvironment() {
    const roomEnv = new RoomEnvironment();
    const envMap = this.pmremGenerator.fromScene(roomEnv, 0.04).texture;
    this.scene.environment = envMap;
    this.pmremGenerator.dispose();
    console.log('🏠 Применено RoomEnvironment');
    this.refreshEnvMapIntensity();
  }

  refreshEnvMapIntensity() {
    if (!this.model) return;
    this.model.traverse((child) => {
      if (!child.isMesh) return;
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      mats.forEach((mat) => {
        if (mat && 'envMapIntensity' in mat) {
          mat.envMapIntensity = this.options.envMapIntensity;
          mat.needsUpdate = true;
        }
      });
    });
  }

  _makeRT(w, h) {
    const dpr = this.renderer.getPixelRatio();
    return new THREE.WebGLRenderTarget(w * dpr, h * dpr, {
      type: THREE.HalfFloatType,
      samples: this.options.msaaSamples,
    });
  }

  initSelectiveBloom() {
    const { clientWidth: w, clientHeight: h } = this.container;
    const size = new THREE.Vector2(w, h);

    const renderScene = new RenderPass(this.scene, this.camera);
    renderScene.clear = true;
    renderScene.clearAlpha = 0;

    this.bloomPass = new UnrealBloomPass(
      size,
      this.options.bloomStrength,
      this.options.bloomRadius,
      this.options.bloomThreshold
    );
    this.bloomComposer = new EffectComposer(this.renderer, this._makeRT(w, h));
    this.bloomComposer.renderToScreen = false;
    this.bloomComposer.addPass(renderScene);
    this.bloomComposer.addPass(this.bloomPass);

    const mixPass = new ShaderPass(
      new THREE.ShaderMaterial({
        uniforms: {
          baseTexture: { value: null },
          bloomTexture: { value: this.bloomComposer.renderTarget2.texture },
        },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform sampler2D baseTexture;
          uniform sampler2D bloomTexture;
          varying vec2 vUv;
          void main() {
            vec4 base = texture2D(baseTexture, vUv);
            vec4 bloom = texture2D(bloomTexture, vUv);
            gl_FragColor = vec4(base.rgb + bloom.rgb, base.a);
          }
        `,
      }),
      'baseTexture'
    );
    mixPass.needsSwap = true;

    this.colorGradePass = new ShaderPass(ColorGradeShader);
    this.colorGradePass.uniforms.saturation.value = this.options.saturation;
    this.colorGradePass.uniforms.contrast.value = this.options.contrast;
    this.colorGradePass.uniforms.brightness.value = this.options.brightness;

    this.finalComposer = new EffectComposer(this.renderer, this._makeRT(w, h));
    this.finalComposer.addPass(renderScene);
    this.finalComposer.addPass(mixPass);
    this.finalComposer.addPass(this.colorGradePass);

    this.finalComposer.addPass(new OutputPass());

    if (this.options.useFXAA) {
      const dpr = this.renderer.getPixelRatio();
      this.fxaaPass = new ShaderPass(FXAAShader);
      this.fxaaPass.material.uniforms['resolution'].value.set(
        1 / (w * dpr),
        1 / (h * dpr)
      );
      this.finalComposer.addPass(this.fxaaPass);
    }
  }


  loadModel() {
    const loader = new GLTFLoader();
    loader.load(
      this.options.modelPath,
      (gltf) => {
        this.model = gltf.scene;
        const s = this.options.modelScale;
        this.model.scale.set(s, s, s);
        this.scene.add(this.model);

        this._enhanceTextures(this.model);
        this.logModelStructure();
        this.applyGlowRules();
        this.findHead();
        this.centerModel();

        if (gltf.animations.length > 0) {
          this.mixer = new THREE.AnimationMixer(this.model);
          const idle = gltf.animations.find(a => /idle/i.test(a.name)) || gltf.animations[0];
          if (idle) this.mixer.clipAction(idle).play();
        }
      },
      (xhr) => console.log(`Загрузка: ${(xhr.loaded / xhr.total * 100).toFixed(0)}%`),
      (err) => console.error('Ошибка загрузки модели:', err)
    );
  }

  _enhanceTextures(root) {
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const TEX_KEYS = [
      'map', 'normalMap', 'roughnessMap', 'metalnessMap',
      'aoMap', 'emissiveMap', 'bumpMap', 'displacementMap',
      'alphaMap', 'specularMap', 'clearcoatMap', 'sheenColorMap',
    ];

    root.traverse((child) => {
      if (!child.isMesh) return;
      child.castShadow = true;
      child.receiveShadow = true;

      const mats = Array.isArray(child.material) ? child.material : [child.material];
      mats.forEach((mat) => {
        if (!mat) return;
        TEX_KEYS.forEach((k) => {
          const tex = mat[k];
          if (tex && tex.isTexture) {
            tex.anisotropy = maxAniso;
            tex.minFilter = THREE.LinearMipmapLinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.generateMipmaps = true;
            tex.needsUpdate = true;
          }
        });
      });
    });
  }

  logModelStructure() {
    console.log('📦 Структура модели:');
    this.model.traverse((c) => {
      if (c.isMesh) {
        const matNames = Array.isArray(c.material)
          ? c.material.map(m => m.name).join(', ')
          : c.material?.name;
        console.log(`  🔹 mesh: "${c.name}"  |  material: "${matNames}"`);
      }
    });
  }

  centerModel() {
    if (!this.model) return;
    const { autoCenter, centerOnHead, modelPosition } = this.options;

    if (!autoCenter) {
      this.model.position.set(modelPosition.x, modelPosition.y, modelPosition.z);
      this._baseModelY = this.model.position.y;
      return;
    }

    this.model.position.set(0, 0, modelPosition.z);
    this.model.updateMatrixWorld(true);

    let targetPoint;
    if (centerOnHead && this.head) {
      targetPoint = new THREE.Vector3();
      this.head.getWorldPosition(targetPoint);
    } else {
      const box = new THREE.Box3().setFromObject(this.model);
      targetPoint = new THREE.Vector3();
      box.getCenter(targetPoint);
    }

    this.model.position.x -= targetPoint.x;
    this.model.position.y -= targetPoint.y;
    this.model.position.x += modelPosition.x;
    this.model.position.y += modelPosition.y;
    this._baseModelY = this.model.position.y;

    console.log('🎯 Модель отцентрована. Позиция:', this.model.position);
  }

  applyGlowRules() {
    this.model.traverse((child) => {
      if (!child.isMesh) return;
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      mats.forEach((mat) => {
        if (mat && 'envMapIntensity' in mat) {
          mat.envMapIntensity = this.options.envMapIntensity;
        }
        if (mat?.map) mat.map.colorSpace = THREE.SRGBColorSpace;
      });
    });

    this.options.glowRules.forEach((rule, index) => {
      const matched = this.findMeshesByRule(rule);
      if (matched.length === 0) {
        console.warn(`⚠️ Правило #${index} не нашло мешей:`, rule);
        return;
      }
      matched.forEach((mesh) => this.applyGlowToMesh(mesh, rule));
      console.log(`✨ Правило #${index} применено к ${matched.length} меш(ам):`,
                  matched.map(m => m.name));
    });
  }

  findMeshesByRule(rule) {
    const result = [];
    const target = rule.target || 'mesh';
    const match = rule.match;

    const testName = (name) => {
      if (!name) return false;
      if (typeof match === 'string') return name.toLowerCase().includes(match.toLowerCase());
      if (match instanceof RegExp) return match.test(name);
      return false;
    };

    this.model.traverse((child) => {
      if (!child.isMesh) return;
      if (typeof match === 'function') {
        if (match(child)) result.push(child);
        return;
      }
      if (target === 'mesh') {
        if (testName(child.name)) result.push(child);
      } else if (target === 'material') {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        if (mats.some(m => testName(m?.name))) result.push(child);
      }
    });
    return result;
  }

  applyGlowToMesh(mesh, rule) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach((mat) => {
      if (!mat) return;
      if (rule.emissiveIntensity !== undefined) {
        if (!mat.emissiveMap && mat.map) mat.emissiveMap = mat.map;
        mat.emissive = new THREE.Color(rule.emissiveColor ?? 0xffffff);
        mat.emissiveIntensity = rule.emissiveIntensity;
      }
      if (rule.brightnessMask && (mat.emissiveMap || mat.map)) {
        if (!mat.emissiveMap) mat.emissiveMap = mat.map;
        this.applyBrightnessMaskShader(mat, rule.brightnessMask);
      }
      if (rule.envMapIntensity !== undefined && 'envMapIntensity' in mat) {
        mat.envMapIntensity = rule.envMapIntensity;
      }
      mat.needsUpdate = true;
    });

    if (rule.bloom !== false) {
      mesh.layers.enable(BLOOM_LAYER);
      this.glowMeshes.push(mesh);
    }
  }

  applyBrightnessMaskShader(material, mask) {
    const min = mask.min ?? 0.7;
    const max = mask.max ?? 0.95;
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `
        #ifdef USE_EMISSIVEMAP
          vec4 emissiveColor = texture2D( emissiveMap, vEmissiveMapUv );
          float brightness = max(emissiveColor.r, max(emissiveColor.g, emissiveColor.b));
          float mask = smoothstep(${min.toFixed(3)}, ${max.toFixed(3)}, brightness);
          totalEmissiveRadiance *= emissiveColor.rgb * mask;
        #endif
        `
      );
    };
  }

  findHead() {
    const possibleNames = [
      this.options.headName,
      'Head', 'head', 'HEAD',
      'Bone_Head', 'bone_head',
      'mixamorigHead', 'mixamorig:Head',
      'DEF-spine.006',
    ];
    for (const name of possibleNames) {
      const obj = this.model.getObjectByName(name);
      if (obj) {
        this.head = obj;
        this.headInitialRotation = { x: obj.rotation.x, y: obj.rotation.y, z: obj.rotation.z };
        console.log('✅ Голова найдена:', name);
        return;
      }
    }
    console.warn('⚠️ Голова не найдена. Управление мышью отключено.');
  }

  bindEvents() {
    window.addEventListener('mousemove', (e) => {
      if (!this.options.followMouse) return;
      const rect = this.container.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      this.mouse.x = (e.clientX - cx) / (window.innerWidth / 2);
      this.mouse.y = (e.clientY - cy) / (window.innerHeight / 2);
      this.targetRotation.y = THREE.MathUtils.clamp(
        this.mouse.x * this.options.maxAngleY,
        -this.options.maxAngleY, this.options.maxAngleY
      );
      this.targetRotation.x = THREE.MathUtils.clamp(
        this.mouse.y * this.options.maxAngleX,
        -this.options.maxAngleX, this.options.maxAngleX
      );
    });
    window.addEventListener('resize', () => this.onResize());
  }

  onResize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    const dpr = this.renderer.getPixelRatio();

    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    this.renderer.setSize(w, h);
    this.bloomComposer.setSize(w, h);
    this.finalComposer.setSize(w, h);

    if (this.fxaaPass) {
      this.fxaaPass.material.uniforms['resolution'].value.set(
        1 / (w * dpr),
        1 / (h * dpr)
      );
    }
  }

  darkenNonBloomed(obj) {
    if (obj.isMesh && bloomLayer.test(obj.layers) === false) {
      this.materialsBackup[obj.uuid] = obj.material;
      obj.material = darkMaterial;
    }
  }

  restoreMaterial(obj) {
    if (this.materialsBackup[obj.uuid]) {
      obj.material = this.materialsBackup[obj.uuid];
      delete this.materialsBackup[obj.uuid];
    }
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    const delta = this.clock.getDelta();
    const time = this.clock.getElapsedTime();

    if (this.mixer) this.mixer.update(delta);

    if (this.head && this.headInitialRotation) {
      const lerp = this.options.lerpFactor;
      const init = this.headInitialRotation;
      const breath = this.options.slowDrift ? Math.sin(time * 1.5) * 0.02 : 0;
      this.head.rotation.y += ((init.y + this.targetRotation.y) - this.head.rotation.y) * lerp;
      this.head.rotation.x += ((init.x + this.targetRotation.x + breath) - this.head.rotation.x) * lerp;
    }

    if (this.model && this.options.slowDrift) {
      const baseY = this._baseModelY ?? this.options.modelPosition.y;
      this.model.rotation.y = Math.sin(time * 0.4) * 0.05;
      this.model.position.y = baseY + Math.sin(time * 1.2) * 0.02;
    }

    if (this.glowMeshes.length > 0) {
      this.scene.traverse((o) => this.darkenNonBloomed(o));
      this.bloomComposer.render();
      this.scene.traverse((o) => this.restoreMaterial(o));
      this.finalComposer.render();
    } else {
      this.finalComposer.render();
    }
  }

  setFollowMouse(v) {
    this.options.followMouse = v;
    if (!v) this.targetRotation = { x: 0, y: 0 };
  }

  setBloom({ strength, radius, threshold } = {}) {
    if (strength !== undefined) this.bloomPass.strength = strength;
    if (radius !== undefined) this.bloomPass.radius = radius;
    if (threshold !== undefined) this.bloomPass.threshold = threshold;
  }

  setExposure(v) {
    this.renderer.toneMappingExposure = v;
  }

  setColorGrade({ saturation, contrast, brightness } = {}) {
    if (saturation !== undefined) this.colorGradePass.uniforms.saturation.value = saturation;
    if (contrast !== undefined) this.colorGradePass.uniforms.contrast.value = contrast;
    if (brightness !== undefined) this.colorGradePass.uniforms.brightness.value = brightness;
  }

  setEnvMapIntensity(v) {
    this.options.envMapIntensity = v;
    this.refreshEnvMapIntensity();
  }

  recenter() {
    this.centerModel();
  }

  addGlowRule(rule) {
    this.options.glowRules.push(rule);
    if (this.model) {
      const matched = this.findMeshesByRule(rule);
      matched.forEach(m => this.applyGlowToMesh(m, rule));
    }
  }
}


const container = document.getElementById('robo-container');

const robo = new RoboViewer(container, {
  // --- Указать путь до модели: например ./folder_name/robot.glb ---
  modelPath: 'robot.glb',
  headName: 'Head',
  followMouse: true,
  slowDrift: true,

  autoCenter: true,
  centerOnHead: true,
  modelPosition: { x: 0, y: 0, z: -4 },

  exposure: 1.1,
  bloomStrength: 0.5,
  bloomRadius: 0.6,
  bloomThreshold: 0,

  hdriPath: null,
  hdriAsBackground: false,
  useRoomEnvironment: true,
  envMapIntensity: 1.4,

  transparentBackground: true,

  msaaSamples: 8,      
  useFXAA: true,       
  maxPixelRatio: 2,


  saturation: 1.3,
  contrast: 1.08,
  brightness: 0.5,

  glowRules: [
    {
      match: 'Face',
      target: 'mesh',
      emissiveIntensity: 0.1,
      emissiveColor: 0xffffff,
      bloom: true,
    },
  ],
});

window.robo = robo;
