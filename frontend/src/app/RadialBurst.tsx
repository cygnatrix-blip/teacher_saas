import { Canvas, useFrame, useThree } from "@react-three/fiber"
import { useEffect, useMemo, useRef, useState } from "react"
import * as THREE from "three"

/* ------------------------------------------------------------------ */
/* GLSL                                                                */
/* ------------------------------------------------------------------ */

const vertexShader = /* glsl */ `
  attribute float aAngle;
  attribute float aLen;
  attribute float aSeed;
  attribute float aAlong;

  uniform float uTime;
  uniform vec2 uRes;
  uniform vec2 uOrigin;
  uniform float uMax;
  uniform vec2 uMouse;
  uniform float uMouseAmt;
  uniform float uSize;
  uniform float uPR;

  varying float vAlong;
  varying float vSeed;

  void main() {
    float t = uTime;
    float breathe = 0.5 + 0.5 * sin(t * 0.55 + aSeed * 6.2831);
    float pulse = 0.5 + 0.5 * sin(t * 0.9);

    // Each fibre sways on its own slow rhythm; the sway grows toward the tip.
    float sway = sin(t * (0.32 + aSeed * 0.5) + aSeed * 40.0) * (0.035 + 0.035 * aSeed)
               + sin(t * 0.21 + aAngle * 3.0) * 0.02;
    float ang = aAngle + sway * aAlong;

    float len = aLen * uMax * (1.0 + 0.07 * breathe + 0.045 * pulse);
    float r = len * aAlong;

    vec2 dir = vec2(cos(ang), sin(ang));
    vec2 perp = vec2(-dir.y, dir.x);
    float bend = sin(t * 0.4 + aSeed * 20.0 + aAlong * 2.5) * len * 0.028 * aAlong * aAlong;
    vec2 p = uOrigin + dir * r + perp * bend;

    // Soft repulsion around the cursor, strongest at the free ends.
    vec2 d = p - uMouse;
    float sigma = uMax * 0.2;
    float infl = exp(-dot(d, d) / (2.0 * sigma * sigma));
    p += normalize(d + vec2(0.0001)) * infl * uMouseAmt * 42.0 * aAlong;

    gl_Position = vec4(p / uRes * 2.0 - 1.0, 0.0, 1.0);
    gl_PointSize = uSize * uPR * (0.55 + aSeed * 0.9) * (0.85 + 0.3 * pulse);

    vAlong = aAlong;
    vSeed = aSeed;
  }
`

const fragmentShader = /* glsl */ `
  uniform float uTime;
  varying float vAlong;
  varying float vSeed;

  vec3 palette(float s, float a) {
    vec3 purple = vec3(0.50, 0.28, 0.93);
    vec3 magenta = vec3(0.92, 0.18, 0.60);
    vec3 pink = vec3(1.00, 0.42, 0.70);
    vec3 orange = vec3(1.00, 0.58, 0.28);
    // Three loose families of fibres: violet, magenta, and warm pink-to-orange.
    vec3 base = mix(purple, magenta, smoothstep(0.08, 0.38, s));
    base = mix(base, pink, smoothstep(0.42, 0.7, s));
    vec3 tip = mix(magenta, orange, smoothstep(0.62, 0.9, s));
    tip = mix(tip, pink, 0.25 * (1.0 - smoothstep(0.62, 0.9, s)));
    return mix(base, tip, smoothstep(0.35, 0.95, a));
  }

  void main() {
    float pulse = 0.5 + 0.5 * sin(uTime * 0.9);
    vec3 color = palette(vSeed, vAlong);

    #ifdef IS_POINTS
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      float core = smoothstep(0.5, 0.0, d);
      float halo = core * core;
      float spark = smoothstep(0.16, 0.0, d);
      float twinkle = 0.7 + 0.3 * sin(uTime * (1.0 + vSeed * 2.0) + vSeed * 30.0);
      float a = (halo * 0.85 + spark * 0.6) * (0.5 + 0.5 * vSeed) * twinkle;
      color = mix(color, vec3(1.0), pow(core, 6.0) * 0.55);
      gl_FragColor = vec4(color, a);
    #else
      float a = mix(0.55, 0.14, smoothstep(0.0, 1.0, vAlong)) * (0.45 + 0.55 * vSeed);
      a *= 1.0 - 0.7 * smoothstep(0.88, 1.0, vAlong);
      a *= 0.85 + 0.15 * pulse;
      gl_FragColor = vec4(color, a);
    #endif
  }
`

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

function mulberry32(seed: number) {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pickLineCount() {
  const width = window.innerWidth
  const cores = navigator.hardwareConcurrency || 4
  let count = width < 640 ? 340 : width < 1100 ? 560 : 860
  if (cores <= 4) count = Math.floor(count * 0.7)
  return count
}

function buildGeometries(count: number) {
  const rand = mulberry32(7919)
  const angle = new Float32Array(count)
  const length = new Float32Array(count)
  const seed = new Float32Array(count)

  for (let i = 0; i < count; i++) {
    // Triangular-ish spread so the fan is dense in the centre, wide at the edges.
    const avg = (rand() + rand() + rand()) / 3
    const a = Math.PI * (0.5 + (avg - 0.5) * 1.6)
    angle[i] = a
    const bias = 0.7 + 0.3 * Math.sin(a)
    length[i] = Math.min(1, (0.16 + 0.84 * Math.pow(rand(), 0.62)) * bias)
    seed[i] = rand()
  }

  const lineGeo = new THREE.BufferGeometry()
  const lineAngle = new Float32Array(count * 2)
  const lineLen = new Float32Array(count * 2)
  const lineSeed = new Float32Array(count * 2)
  const lineAlong = new Float32Array(count * 2)
  for (let i = 0; i < count; i++) {
    for (let v = 0; v < 2; v++) {
      const k = i * 2 + v
      lineAngle[k] = angle[i]
      lineLen[k] = length[i]
      lineSeed[k] = seed[i]
      lineAlong[k] = v
    }
  }
  lineGeo.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array(count * 6), 3),
  )
  lineGeo.setAttribute("aAngle", new THREE.BufferAttribute(lineAngle, 1))
  lineGeo.setAttribute("aLen", new THREE.BufferAttribute(lineLen, 1))
  lineGeo.setAttribute("aSeed", new THREE.BufferAttribute(lineSeed, 1))
  lineGeo.setAttribute("aAlong", new THREE.BufferAttribute(lineAlong, 1))

  // One glowing dot on every free end, plus extra specks scattered along the fibres.
  const total = Math.floor(count * 2.2)
  const pAngle = new Float32Array(total)
  const pLen = new Float32Array(total)
  const pSeed = new Float32Array(total)
  const pAlong = new Float32Array(total)
  for (let i = 0; i < total; i++) {
    const line = i < count ? i : Math.floor(rand() * count)
    pAngle[i] = angle[line]
    pLen[i] = length[line]
    pSeed[i] = i < count ? seed[line] : rand()
    if (i < count) pAlong[i] = 1
    else if (rand() < 0.15) pAlong[i] = rand() * 0.22
    else pAlong[i] = 1 - Math.pow(rand(), 1.6) * 0.85
  }
  const pointGeo = new THREE.BufferGeometry()
  pointGeo.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array(total * 3), 3),
  )
  pointGeo.setAttribute("aAngle", new THREE.BufferAttribute(pAngle, 1))
  pointGeo.setAttribute("aLen", new THREE.BufferAttribute(pLen, 1))
  pointGeo.setAttribute("aSeed", new THREE.BufferAttribute(pSeed, 1))
  pointGeo.setAttribute("aAlong", new THREE.BufferAttribute(pAlong, 1))

  return { lineGeo, pointGeo, count, total }
}

/* ------------------------------------------------------------------ */
/* Scene                                                               */
/* ------------------------------------------------------------------ */

function Burst({ reducedMotion }: { reducedMotion: boolean }) {
  const { gl, size } = useThree()

  const scene = useMemo(() => {
    const uniforms = {
      uTime: { value: 0 },
      uRes: { value: new THREE.Vector2(1, 1) },
      uOrigin: { value: new THREE.Vector2(0, 0) },
      uMax: { value: 800 },
      uMouse: { value: new THREE.Vector2(-9999, -9999) },
      uMouseAmt: { value: 0 },
      uSize: { value: 5.4 },
      uPR: { value: 1 },
    }
    const common = {
      uniforms,
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: false,
    }
    const geo = buildGeometries(pickLineCount())
    const lines = new THREE.LineSegments(
      geo.lineGeo,
      new THREE.ShaderMaterial(common),
    )
    const points = new THREE.Points(
      geo.pointGeo,
      new THREE.ShaderMaterial({ ...common, defines: { IS_POINTS: "" } }),
    )
    lines.frustumCulled = false
    points.frustumCulled = false
    return { uniforms, lines, points, geo }
  }, [])

  const mouse = useRef({
    target: new THREE.Vector2(-9999, -9999),
    amt: 0,
    eased: new THREE.Vector2(-9999, -9999),
  })
  const quality = useRef({ q: 1, frames: 0, acc: 0 })

  useEffect(() => {
    const el = gl.domElement
    const move = (event: PointerEvent) => {
      const rect = el.getBoundingClientRect()
      const x = event.clientX - rect.left
      const y = rect.height - (event.clientY - rect.top)
      const inside = x >= 0 && x <= rect.width && y >= 0 && y <= rect.height
      mouse.current.target.set(x, y)
      mouse.current.amt = inside ? 1 : 0
      if (mouse.current.eased.x < -9000) mouse.current.eased.set(x, y)
    }
    const leave = () => (mouse.current.amt = 0)
    window.addEventListener("pointermove", move, { passive: true })
    document.addEventListener("pointerleave", leave)
    window.addEventListener("blur", leave)
    return () => {
      window.removeEventListener("pointermove", move)
      document.removeEventListener("pointerleave", leave)
      window.removeEventListener("blur", leave)
    }
  }, [gl])

  useEffect(() => {
    const u = scene.uniforms
    u.uRes.value.set(size.width, size.height)
    u.uOrigin.value.set(size.width / 2, size.height * 0.04)
    u.uMax.value = Math.max(size.height * 0.98, size.width * 0.62)
  }, [scene, size.width, size.height])

  useEffect(
    () => () => {
      scene.geo.lineGeo.dispose()
      scene.geo.pointGeo.dispose()
      ;(scene.lines.material as THREE.Material).dispose()
      ;(scene.points.material as THREE.Material).dispose()
    },
    [scene],
  )

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.05)
    const u = scene.uniforms
    u.uTime.value += dt * (reducedMotion ? 0.3 : 1)
    u.uPR.value = gl.getPixelRatio()

    // Ease the cursor so the response feels fluid rather than snappy.
    const m = mouse.current
    const k = 1 - Math.exp(-dt * 6)
    m.eased.lerp(m.target, k)
    u.uMouse.value.copy(m.eased)
    u.uMouseAmt.value += (m.amt - u.uMouseAmt.value) * (1 - Math.exp(-dt * 4))

    // Adaptive quality: shed fibres if the device cannot hold a smooth frame rate.
    const qs = quality.current
    qs.frames++
    qs.acc += delta
    if (qs.frames >= 90) {
      const avg = qs.acc / qs.frames
      if (avg > 0.026 && qs.q > 0.4) {
        qs.q *= 0.8
        scene.geo.lineGeo.setDrawRange(
          0,
          Math.floor(scene.geo.count * qs.q) * 2,
        )
        scene.geo.pointGeo.setDrawRange(0, Math.floor(scene.geo.total * qs.q))
      }
      qs.frames = 0
      qs.acc = 0
    }
  })

  return (
    <>
      <primitive object={scene.lines} />
      <primitive object={scene.points} />
    </>
  )
}

function webglAvailable() {
  try {
    const canvas = document.createElement("canvas")
    return !!(canvas.getContext("webgl2") || canvas.getContext("webgl"))
  } catch {
    return false
  }
}

export default function RadialBurst() {
  const host = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(true)
  const [supported] = useState(webglAvailable)
  const reducedMotion = useMemo(
    () =>
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false,
    [],
  )

  // Stop rendering entirely while the hero is scrolled out of view.
  useEffect(() => {
    const el = host.current
    if (!el || !("IntersectionObserver" in window)) return
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry.isIntersecting),
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={host} className="saas-burst" aria-hidden="true">
      <div className="saas-burst-glow" />
      {supported && (
        <Canvas
          flat
          linear
          dpr={[1, 1.75]}
          frameloop={visible ? "always" : "never"}
          gl={{
            antialias: true,
            alpha: true,
            powerPreference: "high-performance",
          }}
          camera={{ position: [0, 0, 1] }}
        >
          <Burst reducedMotion={reducedMotion} />
        </Canvas>
      )}
    </div>
  )
}
