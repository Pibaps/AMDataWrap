/**
 * WrappedStageFX V5.1 — High-Impact 3D Cinematic Stage for Wrapped Mode.
 * Features:
 *  - Floating 3D Hero Vinyl Sleeve + Spinning 12" Vinyl Disc that pops & spins in with GSAP on every chapter
 *  - Live cover artwork texture loaded onto the 3D floating sleeve
 *  - Glowing animated halo ring + 160 orbiting golden 3D dust particles
 *  - Dynamic chapter accent PointLight
 */

import * as THREE from "three";
import gsap from "gsap";

const CHAPTER_COLORS = [
  0xe8873e, // 0: Intro — Warm Amber
  0xd2553a, // 1: Top Artist — Terracotta
  0xf2c14e, // 2: Top Album — Collector Gold
  0x5ea8a7, // 3: Top Track — Vinyl Teal
  0x8fa27a, // 4: Chronobiology — Sage
  0xc9a86b, // 5: Finale — Brass
];

export interface WrappedStageFXHandle {
  group: THREE.Group;
  setActive: (active: boolean) => void;
  setChapter: (slideIdx: number, coverUrl?: string | null) => void;
  tick: (dtSec: number) => void;
  dispose: () => void;
}

function createProceduralSleeveTexture(hexColor: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const colorStr = `#${hexColor.toString(16).padStart(6, "0")}`;
    const grad = ctx.createLinearGradient(0, 0, 512, 512);
    grad.addColorStop(0, "#1c1612");
    grad.addColorStop(1, "#0d0a08");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);

    ctx.strokeStyle = colorStr;
    ctx.lineWidth = 6;
    ctx.strokeRect(24, 24, 464, 464);

    // Subtle concentric vinyl emblem
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 2;
    for (let r = 64; r <= 170; r += 26) {
      ctx.beginPath();
      ctx.arc(256, 256, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = colorStr;
    ctx.beginPath();
    ctx.arc(256, 256, 46, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#120e0b";
    ctx.beginPath();
    ctx.arc(256, 256, 12, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.font = "600 18px monospace";
    ctx.textAlign = "center";
    ctx.fillText("AMDATAWRAP · COLLECTOR PRESSING", 256, 462);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createWrappedStageFX(scene: THREE.Scene): WrappedStageFXHandle {
  const group = new THREE.Group();
  group.name = "V5_WrappedStageFX";
  group.visible = false;

  // 1. Floating glowing halo ring positioned cleanly in the open right stage (no tonearm/HUD collision)
  const ringGeo = new THREE.TorusGeometry(0.42, 0.01, 16, 72);
  const ringMat = new THREE.MeshBasicMaterial({
    color: CHAPTER_COLORS[0],
    transparent: true,
    opacity: 0.65,
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.rotation.x = Math.PI / 2;
  ringMesh.position.set(0.82, 0.92, -0.35);
  group.add(ringMesh);

  // 2. Hero Levitating 3D Sleeve + Peeking Spinning Vinyl Disc (sized & framed cleanly on right)
  const heroGroup = new THREE.Group();
  heroGroup.position.set(0.82, 1.12, -0.35);
  group.add(heroGroup);

  const fallbackTex = createProceduralSleeveTexture(CHAPTER_COLORS[0]);
  const sleeveGeo = new THREE.BoxGeometry(0.42, 0.42, 0.014);
  const sleeveMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: fallbackTex,
    roughness: 0.35,
    metalness: 0.1,
  });
  const sideMat = new THREE.MeshStandardMaterial({ color: 0x1e1814, roughness: 0.7 });
  const sleeveMesh = new THREE.Mesh(sleeveGeo, [sideMat, sideMat, sideMat, sideMat, sleeveMat, sideMat]);
  heroGroup.add(sleeveMesh);

  const discGeo = new THREE.CylinderGeometry(0.195, 0.195, 0.006, 48);
  const discMat = new THREE.MeshStandardMaterial({
    color: 0x111111,
    roughness: 0.22,
    metalness: 0.65,
  });
  const discMesh = new THREE.Mesh(discGeo, discMat);
  discMesh.rotation.x = Math.PI / 2;
  discMesh.position.set(0.16, 0, -0.012);
  heroGroup.add(discMesh);

  const labelGeo = new THREE.CylinderGeometry(0.068, 0.068, 0.008, 32);
  const labelMat = new THREE.MeshBasicMaterial({ color: CHAPTER_COLORS[0] });
  const labelMesh = new THREE.Mesh(labelGeo, labelMat);
  labelMesh.rotation.x = Math.PI / 2;
  labelMesh.position.set(0.16, 0, -0.012);
  heroGroup.add(labelMesh);

  // 3. Orbiting golden 3D dust particles
  const particleCount = 160;
  const positions = new Float32Array(particleCount * 3);
  for (let i = 0; i < particleCount; i++) {
    const angle = (i / particleCount) * Math.PI * 2 * 4;
    const radius = 0.55 + (i % 19) * 0.13;
    positions[i * 3] = Math.cos(angle) * radius;
    positions[i * 3 + 1] = 0.65 + ((i * 37) % 100) * 0.02;
    positions[i * 3 + 2] = Math.sin(angle) * radius;
  }
  const partGeo = new THREE.BufferGeometry();
  partGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const partMat = new THREE.PointsMaterial({
    color: CHAPTER_COLORS[0],
    size: 0.036,
    transparent: true,
    opacity: 0.82,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const particles = new THREE.Points(partGeo, partMat);
  group.add(particles);

  // 4. Dynamic accent PointLight
  const accentLight = new THREE.PointLight(CHAPTER_COLORS[0], 2.8, 7.0, 1.6);
  accentLight.position.set(0.45, 2.0, 0.65);
  group.add(accentLight);

  scene.add(group);

  const texLoader = new THREE.TextureLoader();
  texLoader.setCrossOrigin("anonymous");
  let activeTex: THREE.Texture | null = null;
  let lastCoverUrl: string | null = null;
  let elapsed = 0;

  return {
    group,
    setActive(active: boolean) {
      group.visible = active;
      if (active) {
        gsap.fromTo(
          heroGroup.scale,
          { x: 0.01, y: 0.01, z: 0.01 },
          { x: 1, y: 1, z: 1, duration: 0.85, ease: "back.out(1.6)" }
        );
      }
    },
    setChapter(slideIdx: number, coverUrl?: string | null) {
      const hex = CHAPTER_COLORS[Math.max(0, Math.min(CHAPTER_COLORS.length - 1, slideIdx))];
      ringMat.color.setHex(hex);
      partMat.color.setHex(hex);
      accentLight.color.setHex(hex);
      labelMat.color.setHex(hex);

      // Dramatic GSAP spin-in & vinyl slide-out on every chapter change
      gsap.killTweensOf(heroGroup.rotation);
      gsap.killTweensOf(heroGroup.scale);
      gsap.killTweensOf(discMesh.position);
      gsap.fromTo(
        heroGroup.scale,
        { x: 0.72, y: 0.72, z: 0.72 },
        { x: 1, y: 1, z: 1, duration: 0.75, ease: "back.out(1.7)" }
      );
      gsap.fromTo(
        heroGroup.rotation,
        { y: heroGroup.rotation.y - Math.PI * 1.2 },
        { y: -0.22, duration: 0.95, ease: "power3.out" }
      );
      gsap.fromTo(
        discMesh.position,
        { x: 0.02 },
        { x: 0.18, duration: 0.9, ease: "power3.out" }
      );
      gsap.fromTo(
        labelMesh.position,
        { x: 0.02 },
        { x: 0.18, duration: 0.9, ease: "power3.out" }
      );

      if (!coverUrl) {
        const procTex = createProceduralSleeveTexture(hex);
        if (activeTex) activeTex.dispose();
        activeTex = procTex;
        lastCoverUrl = null;
        sleeveMat.color.setHex(0xffffff);
        sleeveMat.map = procTex;
        sleeveMat.needsUpdate = true;
      } else if (coverUrl !== lastCoverUrl) {
        lastCoverUrl = coverUrl;
        const proxied = coverUrl.startsWith("/api/")
          ? coverUrl
          : `/api/artwork-proxy?url=${encodeURIComponent(coverUrl)}&size=500`;
        void fetch(proxied)
          .then((r) => (r.ok ? r.blob() : null))
          .then((blob) => (blob ? createImageBitmap(blob, { imageOrientation: "flipY" }) : null))
          .then((bmp) => {
            if (!bmp) return;
            const tex = new THREE.Texture(bmp);
            tex.flipY = false;
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.needsUpdate = true;
            if (activeTex) activeTex.dispose();
            activeTex = tex;
            sleeveMat.color.setHex(0xffffff);
            sleeveMat.map = tex;
            sleeveMat.needsUpdate = true;
          })
          .catch(() => {
            /* ignore load error */
          });
      }
    },
    tick(dtSec: number) {
      if (!group.visible) return;
      elapsed += dtSec;
      particles.rotation.y += dtSec * 0.16;
      ringMesh.position.y = 0.92 + Math.sin(elapsed * 2.1) * 0.03;
      ringMesh.rotation.z += dtSec * 0.35;
      heroGroup.position.y = 1.12 + Math.sin(elapsed * 1.6) * 0.035;
      discMesh.rotation.y += dtSec * 2.4;
      labelMesh.rotation.y += dtSec * 2.4;
    },
    dispose() {
      scene.remove(group);
      if (activeTex) activeTex.dispose();
      ringGeo.dispose();
      ringMat.dispose();
      sleeveGeo.dispose();
      sleeveMat.dispose();
      sideMat.dispose();
      discGeo.dispose();
      discMat.dispose();
      labelGeo.dispose();
      labelMat.dispose();
      partGeo.dispose();
      partMat.dispose();
    },
  };
}
