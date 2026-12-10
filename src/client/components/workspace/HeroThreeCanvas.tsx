import { useEffect, useRef } from 'react';
import * as THREE from 'three';

export function HeroThreeCanvas() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = canvas?.parentElement;
    if (!canvas || !container) return;

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const getSize = () => ({
      w: container.clientWidth || 960,
      h: container.clientHeight || 340,
    });
    const initialSize = getSize();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      return;
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, initialSize.w / initialSize.h, 0.1, 100);
    camera.position.set(0, 0.55, 7.6);

    renderer.setSize(initialSize.w, initialSize.h, false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;

    scene.add(new THREE.HemisphereLight(0xfff3d6, 0x0c1e17, 0.9));
    const key = new THREE.DirectionalLight(0xfff0cc, 1.75);
    key.position.set(4, 6, 6);
    scene.add(key);

    const emeraldGlow = new THREE.PointLight(0x34d399, 1.5, 14);
    emeraldGlow.position.set(-2, -1.5, 2.5);
    scene.add(emeraldGlow);

    const beaconGroup = new THREE.Group();
    const isNarrowInitial = initialSize.w < 768;
    beaconGroup.position.set(isNarrowInitial ? 0 : 2.35, isNarrowInitial ? -0.35 : 0.12, 0);
    beaconGroup.scale.setScalar(isNarrowInitial ? 0.68 : 0.84);
    scene.add(beaconGroup);

    const shape = new THREE.Shape();
    const s = 0.88;
    const r = 0.24;
    shape.moveTo(-s + r, -s);
    shape.lineTo(s - r, -s);
    shape.quadraticCurveTo(s, -s, s, -s + r);
    shape.lineTo(s, s - r);
    shape.quadraticCurveTo(s, s, s - r, s);
    shape.lineTo(-s + r, s);
    shape.quadraticCurveTo(-s, s, -s, s - r);
    shape.lineTo(-s, -s + r);
    shape.quadraticCurveTo(-s, -s, -s + r, -s);

    const tileGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.28,
      bevelEnabled: true,
      bevelSegments: 5,
      bevelSize: 0.08,
      bevelThickness: 0.08,
    });
    tileGeo.center();

    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xe5ca94,
      metalness: 0.55,
      roughness: 0.28,
    });
    const coreTile = new THREE.Mesh(tileGeo, goldMat);
    coreTile.rotation.set(-0.14, -0.28, 0.08);
    beaconGroup.add(coreTile);

    const emeraldMat = new THREE.MeshStandardMaterial({
      color: 0x132c22,
      metalness: 0.3,
      roughness: 0.32,
    });
    const pinRing = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.072, 16, 36), emeraldMat);
    pinRing.position.set(0, 0.12, 0.22);
    coreTile.add(pinRing);

    const pinTip = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.4, 24), emeraldMat);
    pinTip.rotation.z = Math.PI;
    pinTip.position.set(0, -0.22, 0.22);
    coreTile.add(pinTip);

    const pinDot = new THREE.Mesh(new THREE.SphereGeometry(0.1, 18, 18), goldMat);
    pinDot.position.set(0, 0.12, 0.24);
    coreTile.add(pinDot);

    const satMat = new THREE.MeshStandardMaterial({
      color: 0x1e4b39,
      metalness: 0.2,
      roughness: 0.35,
      transparent: true,
      opacity: 0.9,
    });
    const satAccent = new THREE.MeshStandardMaterial({
      color: 0xf2e2be,
      metalness: 0.45,
      roughness: 0.25,
    });
    const satGeo = new THREE.BoxGeometry(0.7, 0.7, 0.14);

    const satConfigs: Array<{ pos: [number, number, number]; phase: number; glyph: 'key' | 'audio' | 'card' }> = [
      { pos: [-1.72, 0.22, -0.25], phase: 0, glyph: 'key' },
      { pos: [1.62, 0.62, -0.35], phase: 2.0, glyph: 'audio' },
      { pos: [1.38, -1.02, 0.4], phase: 4.1, glyph: 'card' },
    ];

    const sats = satConfigs.map((cfg) => {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(satGeo, satMat));
      let icon: THREE.Mesh;
      if (cfg.glyph === 'key') {
        icon = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.032, 10, 24), satAccent);
      } else if (cfg.glyph === 'audio') {
        icon = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.032, 10, 24, Math.PI), satAccent);
      } else {
        icon = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.2, 0.04), satAccent);
      }
      icon.position.z = 0.08;
      g.add(icon);
      g.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      beaconGroup.add(g);
      return { group: g, baseY: cfg.pos[1], phase: cfg.phase };
    });

    const radar = new THREE.Group();
    radar.position.set(0, -1.35, 0);
    radar.rotation.x = Math.PI / 2;
    beaconGroup.add(radar);

    [0.85, 1.4, 2.0, 2.65].forEach((rad, i) => {
      const rg = new THREE.RingGeometry(rad - 0.015, rad, 64);
      const rm = new THREE.MeshBasicMaterial({
        color: i === 1 ? 0xe5ca94 : 0x3c7a60,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: i === 1 ? 0.4 : 0.24,
      });
      radar.add(new THREE.Mesh(rg, rm));
    });

    const sweepGeo = new THREE.CircleGeometry(2.62, 48, 0, Math.PI / 3.5);
    const sweepMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.12,
    });
    const sweep = new THREE.Mesh(sweepGeo, sweepMat);
    sweep.position.z = -0.01;
    radar.add(sweep);

    const mouse = { x: 0, y: 0, tx: 0, ty: 0 };
    const onPointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      mouse.tx = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      mouse.ty = -((e.clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1;
    };

    const onResize = () => {
      const sz = getSize();
      camera.aspect = sz.w / Math.max(sz.h, 1);
      camera.updateProjectionMatrix();
      renderer.setSize(sz.w, sz.h, false);
      const narrow = sz.w < 768;
      beaconGroup.position.set(narrow ? 0 : 2.35, narrow ? -0.35 : 0.12, 0);
      beaconGroup.scale.setScalar(narrow ? 0.68 : 0.84);
    };

    container.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('resize', onResize);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    resizeObserver?.observe(container);

    const clock = new THREE.Clock();
    let frameId = 0;

    const animate = () => {
      frameId = window.requestAnimationFrame(animate);
      const t = prefersReducedMotion ? 0 : clock.getElapsedTime();
      mouse.x += (mouse.tx - mouse.x) * 0.06;
      mouse.y += (mouse.ty - mouse.y) * 0.06;

      beaconGroup.rotation.y = mouse.x * 0.22;
      beaconGroup.rotation.x = -mouse.y * 0.12;
      coreTile.position.y = Math.sin(t * 1.3) * 0.09;
      coreTile.rotation.y = -0.28 + Math.sin(t * 0.7) * 0.14;

      sats.forEach(({ group, baseY, phase }) => {
        group.position.y = baseY + Math.sin(t * 1.15 + phase) * 0.12;
        group.rotation.y = Math.sin(t * 0.65 + phase) * 0.22;
      });
      sweep.rotation.z = -t * 0.7;

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      window.cancelAnimationFrame(frameId);
      container.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('resize', onResize);
      resizeObserver?.disconnect();
      tileGeo.dispose();
      satGeo.dispose();
      sweepGeo.dispose();
      goldMat.dispose();
      emeraldMat.dispose();
      satMat.dispose();
      satAccent.dispose();
      sweepMat.dispose();
      renderer.dispose();
    };
  }, []);

  return (
    <canvas
      id="hero-3d-canvas"
      ref={canvasRef}
      className="absolute inset-0 w-full h-full pointer-events-none"
      aria-hidden="true"
    />
  );
}
