/* =====================================================================
 *  梦幻圣诞 · 3D 粒子动画（独立模块，由主页面的「梦幻圣诞」按钮动态加载）
 *  ---------------------------------------------------------------------
 *  流程（时间轴见下方 TIMELINE，单位：秒；想改节奏只改这一处）：
 *    1. 星点汇聚 → 发光圣诞树 + 粉/蓝/紫礼物盒 + 金色星星顶饰 + 白/粉球饰
 *    2. 树与礼物消散 → 重新排列成粉色发光爱心（边缘星光闪烁）
 *    3. 爱心前依次弹出 3 张「奶蛙」圣诞拍立得
 *    4. 照片消失 → 爱心再次重组为圣诞树与礼物 → 整体粒子消散回归星空
 *
 *  实现：所有粒子在 CPU 里只生成一次三套位置（树 / 爱心 / 星空），
 *        形态之间的插值、螺旋飞行、闪烁都在顶点着色器里完成（GPU）。
 *  奶蛙照片：默认用代码现场画（可爱的卡通奶蛙）。想换成真实照片：
 *        把图片放到 dream/frog1.jpg、frog2.jpg、frog3.jpg（或 .png），会自动优先使用。
 * ===================================================================== */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const N = isMobile ? 9000 : 18000;                 // 主粒子数
const rnd = (a = 0, b = 1) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sstep = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const TAU = Math.PI * 2;

/* ---------------- 时间轴（秒） ----------------
 * 状态编号：0=圣诞树  1=爱心  2=星空
 * 每一段 move 表示 from→to 的形态变换（粒子带随机延迟，所以真正耗时略长于 dur） */
const STATE_TREE = 0, STATE_HEART = 1, STATE_SPACE = 2;
const T = {
  gather: { at: 0.6,  dur: 4.2, from: STATE_SPACE, to: STATE_TREE,  label: '星光汇聚，点亮圣诞树' },
  tree1:  { at: 5.6,  label: '礼物与星星，都在等你' },
  toHeart:{ at: 8.6,  dur: 3.4, from: STATE_TREE,  to: STATE_HEART, label: '星光重新排列，化作爱心' },
  heart:  { at: 12.4, label: '' },
  photos: { at: 13.2, each: 3.7, count: 3 },                 // 13.2 ~ 24.3
  toTree: { at: 25.4, dur: 3.6, from: STATE_HEART, to: STATE_TREE,  label: '爱心再次重组为圣诞树' },
  tree2:  { at: 29.4, label: '圣诞快乐' },
  fade:   { at: 32.4, dur: 4.2, from: STATE_TREE,  to: STATE_SPACE, label: '星光散去，回归星空' },
  end:    { at: 38.6 }
};

/* ============ 粒子形态生成 ============ */
const TREE_Y0 = -3.0, TREE_Y1 = 5.2;     // 树身高度范围
const TIERS = [                          // 四层树冠：[底部 y, 顶部 y, 底部半径]
  [-3.0, 0.2, 3.5], [-1.2, 1.9, 2.8], [0.5, 3.6, 2.1], [2.2, 5.2, 1.4]
];
const GIFT_DEFS = [                      // 礼物盒：[x, z, 宽, 高, 深, 盒色, 丝带色, 旋转]
  [-3.6, 1.9, 1.5, 1.2, 1.4, 'pink',   'white',  0.3],
  [-1.7, 3.1, 1.2, 0.9, 1.2, 'blue',   'gold',  -0.2],
  [ 1.2, 3.2, 1.6, 1.4, 1.5, 'purple', 'pink',   0.15],
  [ 3.4, 1.7, 1.2, 1.0, 1.2, 'pink',   'gold',  -0.4],
  [ 0.2, 2.2, 1.0, 0.8, 1.0, 'blue',   'white',  0.5],
  [-3.9,-0.9, 1.1, 0.9, 1.1, 'purple', 'white',  0.1],
  [ 3.8,-1.2, 1.3, 1.1, 1.2, 'blue',   'pink',  -0.3]
];
const BASE_Y = -3.35;                    // 礼物放置的地面高度
const COL = {                            // 柔和梦幻色板（线性亮度，适合加色混合）
  mint:  [0.30, 0.95, 0.72], teal: [0.22, 0.80, 0.85], leaf: [0.45, 1.00, 0.62],
  white: [1.00, 1.00, 1.00], pinkW: [1.00, 0.72, 0.86],
  pink:  [1.00, 0.42, 0.72], rose: [1.00, 0.30, 0.55], hot: [1.00, 0.55, 0.80],
  blue:  [0.42, 0.68, 1.00], purple:[0.70, 0.48, 1.00],
  gold:  [1.00, 0.80, 0.30], warm: [1.00, 0.88, 0.62]
};
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const jit = (c, k = 0.12) => c.map(v => clamp(v * (1 + rnd(-k, k)), 0, 1.4));

/* 五角星轮廓上的点（xy 平面，R=外半径，r=内半径） */
function starOutline(R, r, u){
  const n = 10, f = u * n, i = Math.floor(f) % n, t = f - Math.floor(f);
  const pt = k => { const a = Math.PI / 2 + k * Math.PI / 5, rr = (k % 2 === 0) ? R : r; return [Math.cos(a) * rr, Math.sin(a) * rr]; };
  const A = pt(i), B = pt(i + 1);
  return [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t];
}

function buildShapes(){
  const P0 = new Float32Array(N * 3), C0 = new Float32Array(N * 3), S0 = new Float32Array(N);   // 树
  const P1 = new Float32Array(N * 3), C1 = new Float32Array(N * 3), S1 = new Float32Array(N);   // 爱心
  const P2 = new Float32Array(N * 3), C2 = new Float32Array(N * 3), S2 = new Float32Array(N);   // 星空
  const R  = new Float32Array(N * 4);                      // x=延迟 y=相位 z=闪烁速度 w=边缘/闪光标记
  const set = (P, C, S, i, p, c, s) => { P[i*3] = p[0]; P[i*3+1] = p[1]; P[i*3+2] = p[2]; C[i*3] = c[0]; C[i*3+1] = c[1]; C[i*3+2] = c[2]; S[i] = s; };

  /* ---- 分配：各部件占的粒子比例 ---- */
  const share = { body: .46, garland: .07, balls: .07, star: .05, gifts: .24, trunk: .02, ground: .09 };
  const bounds = []; let acc = 0;
  for (const k in share){ acc += share[k]; bounds.push([k, Math.round(acc * N)]); }
  const partOf = i => { for (const [k, e] of bounds) if (i < e) return k; return 'ground'; };

  /* 球饰：沿树面均匀撒点（白、粉交替） */
  const balls = [];
  for (let b = 0; b < 26; b++){
    const h = 0.08 + 0.80 * (b + rnd(0.1, 0.9)) / 26, ang = b * 2.399 + rnd(-.3, .3);   // 黄金角，分布均匀
    const y = TREE_Y0 + h * (TREE_Y1 - TREE_Y0 - 0.3), r = treeRadius(y) * 0.98 + 0.12;
    balls.push({ c: [Math.cos(ang) * r, y, Math.sin(ang) * r], col: b % 2 ? COL.pinkW : COL.white, pink: b % 2 });
  }
  /* 礼物盒表面采样 */
  const gifts = GIFT_DEFS.map(g => ({ x: g[0], z: g[1], w: g[2], h: g[3], d: g[4], box: COL[g[5]], rib: COL[g[6]], rot: g[7] }));

  for (let i = 0; i < N; i++){
    const part = partOf(i);
    let p, c, s = 1;
    if (part === 'body'){
      const y = rnd(TREE_Y0 + 0.1, TREE_Y1 - 0.2), rmax = treeRadius(y);
      const surf = Math.random() < 0.82, rr = surf ? rmax * rnd(0.9, 1) : rmax * Math.sqrt(Math.random());
      const a = rnd(0, TAU);
      p = [Math.cos(a) * rr, y, Math.sin(a) * rr];
      const t = (y - TREE_Y0) / (TREE_Y1 - TREE_Y0);
      c = jit(mixc(mixc(COL.teal, COL.mint, t), COL.leaf, Math.random() * 0.5));
      if (Math.random() < 0.06) c = COL.white;
      s = rnd(0.7, 1.2);
    } else if (part === 'garland'){                       // 螺旋灯串：粉/暖白/淡蓝
      const t = Math.random(), y = TREE_Y0 + 0.3 + t * (TREE_Y1 - TREE_Y0 - 0.9), a = t * TAU * 5.5 + rnd(-.04, .04);
      const r = treeRadius(y) + 0.1;
      p = [Math.cos(a) * r, y, Math.sin(a) * r];
      c = [COL.warm, COL.pinkW, COL.blue][i % 3]; s = rnd(1.1, 1.6);
    } else if (part === 'balls'){
      const b = balls[i % balls.length], v = randSphere(0.26);
      p = [b.c[0] + v[0], b.c[1] + v[1], b.c[2] + v[2]];
      c = jit(b.col, 0.05); s = rnd(1.5, 2.2);
    } else if (part === 'star'){                          // 金色星星顶饰：5 角星轮廓 + 填充，带厚度
      const edge = Math.random() < 0.55, o = starOutline(0.95, 0.42, Math.random());
      const f = edge ? 1 : Math.sqrt(Math.random());
      p = [o[0] * f, TREE_Y1 + 0.55 + o[1] * f, rnd(-0.14, 0.14) * (1.2 - f * 0.6)];
      c = mixc(COL.gold, COL.white, Math.random() * 0.45); s = rnd(1.8, 3.0);
    } else if (part === 'gifts'){
      const g = gifts[i % gifts.length];
      [p, c, s] = giftPoint(g);
    } else if (part === 'trunk'){
      const a = rnd(0, TAU), r = rnd(0, 0.38), y = rnd(BASE_Y, TREE_Y0 + 0.4);
      p = [Math.cos(a) * r, y, Math.sin(a) * r]; c = [0.7, 0.45, 0.35]; s = 0.9;
    } else {                                              // 地面：雪地光斑
      const a = rnd(0, TAU), r = 5.4 * Math.sqrt(Math.random());
      p = [Math.cos(a) * r, BASE_Y + rnd(-0.05, 0.05), Math.sin(a) * r];
      c = mixc(COL.blue, COL.white, Math.random() * 0.6); s = rnd(0.5, 1.0);
    }
    set(P0, C0, S0, i, p, c, s);
    R[i*4] = Math.random(); R[i*4+1] = rnd(0, TAU); R[i*4+2] = rnd(0.6, 2.4); R[i*4+3] = 0;

    /* ---- 爱心：每个粒子分配一个爱心上的位置 ---- */
    const kind = Math.random();
    let hp, hc, hs;
    if (kind < 0.30){                                     // 轮廓线：星光闪烁
      const t = Math.random() * TAU, x = 16 * Math.pow(Math.sin(t), 3), y = 13 * Math.cos(t) - 5 * Math.cos(2*t) - 2 * Math.cos(3*t) - Math.cos(4*t);
      const k = HEART_K * (1 + rnd(-0.015, 0.025));
      hp = [x * k + rnd(-.06, .06), y * k + HEART_Y + rnd(-.06, .06), rnd(-0.55, 0.55)];
      hc = mixc(COL.hot, COL.white, Math.random() < 0.35 ? rnd(0.5, 1) : rnd(0, 0.3)); hs = rnd(1.1, 2.4);
      R[i*4+3] = Math.random() < 0.5 ? 1 : 0.4;
    } else {                                              // 饱满的鼓形曲面 + 内部
      const t = Math.random() * TAU, sc = kind < 0.85 ? Math.sqrt(rnd(0.55, 1)) : Math.sqrt(Math.random());
      const x = 16 * Math.pow(Math.sin(t), 3), y = 13 * Math.cos(t) - 5 * Math.cos(2*t) - 2 * Math.cos(3*t) - Math.cos(4*t);
      const belly = Math.sqrt(Math.max(0, 1 - sc * sc)) * 2.1;       // 越靠中心越鼓
      const side = Math.random() < 0.5 ? 1 : -1, zz = side * belly * (kind < 0.85 ? rnd(0.85, 1) : Math.random());
      hp = [x * sc * HEART_K, y * sc * HEART_K + HEART_Y, zz];
      hc = jit(mixc(COL.rose, COL.pink, Math.random()), 0.1);
      hc = mixc(hc, COL.white, sc < 0.4 ? rnd(0, 0.2) : 0);
      hs = rnd(0.8, 1.5);
    }
    set(P1, C1, S1, i, hp, hc, hs);

    /* ---- 星空：远处大范围散点，暗淡 ---- */
    const sv = randSphere(1), rad = rnd(9, 30);
    const sp = [sv[0] * rad * 1.5, sv[1] * rad * 0.9, sv[2] * rad * 0.7 - 6];
    set(P2, C2, S2, i, sp, mixc(COL.blue, COL.white, Math.random()), rnd(0.3, 0.6));
    // 星空态整体偏暗：颜色缩放
    C2[i*3] *= 0.5; C2[i*3+1] *= 0.5; C2[i*3+2] *= 0.55;
  }
  return { P0, C0, S0, P1, C1, S1, P2, C2, S2, R };
}
const HEART_K = 0.34, HEART_Y = 0.3;
function treeRadius(y){                                    // 树在高度 y 处的半径（带轻微波浪的多层树冠）
  for (let i = TIERS.length - 1; i >= 0; i--){
    const [y0, y1, r0] = TIERS[i];
    if (y >= y0){ const t = clamp((y - y0) / (y1 - y0), 0, 1); return r0 * (1 - t * 0.92) * (1 + 0.04 * Math.sin(y * 9)); }
  }
  return TIERS[0][2];
}
function randSphere(r){
  const u = Math.random() * 2 - 1, a = Math.random() * TAU, s = Math.sqrt(1 - u * u), k = r * Math.cbrt(Math.random());
  return [s * Math.cos(a) * k, u * k, s * Math.sin(a) * k];
}
/* 礼物盒：盒面 + 十字丝带（丝带颜色不同）+ 顶部蝴蝶结 */
function giftPoint(g){
  const roll = Math.random();
  let lx, ly, lz, col, size = 1.0;
  if (roll < 0.10){                                         // 蝴蝶结：顶上两个小环
    const side = Math.random() < 0.5 ? -1 : 1, a = Math.random() * TAU;
    lx = side * (0.22 + 0.18 * Math.cos(a)) * g.w; ly = g.h + 0.10 + 0.20 * Math.abs(Math.sin(a)); lz = 0.10 * Math.sin(a) * g.d;
    col = g.rib; size = 1.5;
  } else {
    // 盒子表面：随机选一个面
    const f = Math.floor(Math.random() * 5);                  // 0..3 侧面，4 顶面（底面看不到）
    const u = Math.random() - 0.5, v = Math.random();
    if (f === 4){ lx = u * g.w; lz = (Math.random() - 0.5) * g.d; ly = g.h; }
    else if (f === 0){ lx = u * g.w; lz = g.d / 2; ly = v * g.h; }
    else if (f === 1){ lx = u * g.w; lz = -g.d / 2; ly = v * g.h; }
    else if (f === 2){ lx = g.w / 2; lz = u * g.d; ly = v * g.h; }
    else { lx = -g.w / 2; lz = u * g.d; ly = v * g.h; }
    const onRibbon = Math.abs(lx) < g.w * 0.09 || Math.abs(lz) < g.d * 0.09;
    const onEdge = (Math.abs(Math.abs(lx) - g.w / 2) < 0.04) + (Math.abs(Math.abs(lz) - g.d / 2) < 0.04) + (Math.abs(ly - g.h) < 0.04) >= 2;
    col = onRibbon ? g.rib : mixc(g.box, COL.white, onEdge ? 0.4 : rnd(0, 0.15));
    size = onRibbon ? 1.3 : 1.0;
  }
  const cs = Math.cos(g.rot), sn = Math.sin(g.rot);
  return [[g.x + lx * cs - lz * sn, BASE_Y + ly, g.z + lx * sn + lz * cs], jit(col, 0.06), size * rnd(0.9, 1.3)];
}

/* ============ 着色器 ============ */
const VERT = /* glsl */`
attribute vec3 p1; attribute vec3 p2;
attribute vec3 c0; attribute vec3 c1; attribute vec3 c2;
attribute vec3 aS;               // 三种形态下的粒子大小
attribute vec4 aR;               // x 延迟  y 相位  z 闪烁速度  w 边缘闪光标记
uniform float uTime, uK, uPx, uBright, uHeart, uPix;
uniform int uFrom, uTo;
varying vec3 vC; varying float vA;
vec3 selP(int i){ return i==0 ? position : (i==1 ? p1 : p2); }
vec3 selC(int i){ return i==0 ? c0 : (i==1 ? c1 : c2); }
float selS(int i){ return i==0 ? aS.x : (i==1 ? aS.y : aS.z); }
void main(){
  float d = aR.x * 0.42;
  float k = clamp((uK - d) / 0.58, 0.0, 1.0);
  k = k * k * (3.0 - 2.0 * k);
  vec3 a = selP(uFrom), b = selP(uTo);
  vec3 p = mix(a, b, k);
  float bump = sin(k * 3.14159);
  // 飞行途中绕 Y 轴螺旋 + 向外鼓一点，形成漩涡般的汇聚 / 散开
  float ang = bump * (aR.y - 3.14159) * 0.55;
  float cs = cos(ang), sn = sin(ang);
  p.xz = mat2(cs, -sn, sn, cs) * p.xz;
  p += normalize(vec3(sin(aR.y*7.0), cos(aR.y*5.0), sin(aR.y*3.0))) * bump * 1.6;
  // 静止时的轻微漂浮
  float dz = (uFrom == 2 || uTo == 2) ? 0.25 : 0.07;
  p += vec3(sin(uTime*0.7 + aR.y*3.0), cos(uTime*0.6 + aR.y*5.0), sin(uTime*0.5 + aR.y*2.0)) * dz;

  vec3 col = mix(selC(uFrom), selC(uTo), k);
  float sz = mix(selS(uFrom), selS(uTo), k);
  // 闪烁：普通粒子轻闪；爱心边缘粒子在爱心态强烈星芒
  float tw = 0.78 + 0.22 * sin(uTime * aR.z * 2.2 + aR.y * 6.0);
  float heartAmt = mix(uFrom == 1 ? 1.0 : 0.0, uTo == 1 ? 1.0 : 0.0, k) * uHeart;
  float spark = pow(max(0.0, sin(uTime * (1.2 + aR.z) + aR.y * 9.0)), 10.0) * aR.w * heartAmt;
  tw += spark * 2.4;
  sz *= 1.0 + spark * 1.6;
  vC = col * tw * uBright * 0.62;
  vA = 1.0;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(sz * 0.058 * uPx / -mv.z, 1.2, 40.0 * uPix);
}`;
const FRAG = /* glsl */`
uniform sampler2D uTex;
varying vec3 vC; varying float vA;
void main(){
  float g = texture2D(uTex, gl_PointCoord).a;
  if (g < 0.01) discard;
  gl_FragColor = vec4(vC * g, g);
}`;
const STAR_VERT = /* glsl */`
attribute float aPh; attribute float aSz;
uniform float uTime, uPx;
varying float vT;
void main(){
  vT = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(uTime * (0.8 + aPh * 0.5) + aPh * 40.0), 2.0);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(aSz * 0.4 * uPx / -mv.z * (0.7 + vT * 0.6), 1.0, 7.0);
}`;
const STAR_FRAG = /* glsl */`
uniform sampler2D uTex; varying float vT;
void main(){
  float g = texture2D(uTex, gl_PointCoord).a;
  if (g < 0.01) discard;
  gl_FragColor = vec4(vec3(0.75, 0.85, 1.0) * g * vT * 1.2, g);
}`;

/* 圆形发光贴图（用 alpha 通道当亮度） */
function glowTexture(sharp){
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, '#fff'); gr.addColorStop(sharp ? 0.15 : 0.25, 'rgba(255,255,255,0.75)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.14)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); return t;
}

/* ============ 奶蛙拍立得 ============ */
/* 画一只圆滚滚的奶蛙（奶白偏绿）。opts: hat/glasses/suit/sack/scarf */
function drawFrog(g, cx, cy, S, o){
  const lw = S * 0.018;
  g.lineJoin = g.lineCap = 'round';
  const body = '#f1f6dc', bodyShade = '#dbe8bd', line = '#6e8a5c';
  // 礼物袋（在身后，靠右肩）
  if (o.sack){
    g.save(); g.translate(cx + S * 0.34, cy - S * 0.12); g.rotate(0.35);
    g.fillStyle = '#b02a3e'; g.strokeStyle = '#7a1b2b'; g.lineWidth = lw;
    g.beginPath(); g.moveTo(-S * 0.05, S * 0.24); g.bezierCurveTo(-S * 0.30, S * 0.12, -S * 0.26, -S * 0.22, -S * 0.06, -S * 0.26);
    g.lineTo(S * 0.12, -S * 0.26); g.bezierCurveTo(S * 0.30, -S * 0.20, S * 0.30, S * 0.14, S * 0.10, S * 0.24); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#e6c15a'; g.beginPath(); g.ellipse(S * 0.03, -S * 0.26, S * 0.13, S * 0.04, 0, 0, TAU); g.fill();          // 袋口金带
    g.strokeStyle = '#f7e08a'; g.lineWidth = lw * 1.4; g.beginPath(); g.moveTo(-S * 0.1, -S * 0.04); g.lineTo(S * 0.18, S * 0.1); g.stroke();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(-S * 0.03, S * 0.02, S * 0.025, 0, TAU); g.fill();
    g.restore();
  }
  // 身体
  const bodyCol = o.suit ? '#d92f48' : body;
  g.fillStyle = body; g.strokeStyle = line; g.lineWidth = lw;
  g.beginPath(); g.ellipse(cx, cy + S * 0.20, S * 0.30, S * 0.30, 0, 0, TAU); g.fill(); g.stroke();
  g.fillStyle = bodyShade; g.beginPath(); g.ellipse(cx, cy + S * 0.30, S * 0.20, S * 0.16, 0, 0, Math.PI); g.fill();              // 奶白肚皮
  if (o.suit){                                                           // 圣诞老人服：红衣、白绒边、黑腰带
    g.fillStyle = bodyCol; g.strokeStyle = '#8f1d31';
    g.beginPath(); g.ellipse(cx, cy + S * 0.24, S * 0.30, S * 0.27, 0, 0, TAU); g.fill(); g.stroke();
    g.fillStyle = '#fff'; g.strokeStyle = '#e4e4ee';
    g.beginPath(); g.ellipse(cx, cy + S * 0.24, S * 0.07, S * 0.27, 0, 0, TAU); g.fill();
    g.fillStyle = '#2a2a35'; g.fillRect(cx - S * 0.30, cy + S * 0.28, S * 0.60, S * 0.06);
    g.fillStyle = '#f2c94c'; g.fillRect(cx - S * 0.045, cy + S * 0.272, S * 0.09, S * 0.076);
    g.fillStyle = '#fff'; g.beginPath(); g.ellipse(cx, cy + S * 0.485, S * 0.30, S * 0.04, 0, 0, TAU); g.fill();
  }
  // 小手
  g.fillStyle = body; g.strokeStyle = line;
  for (const sx of [-1, 1]){
    g.beginPath(); g.ellipse(cx + sx * S * 0.29, cy + S * 0.22, S * 0.06, S * 0.09, sx * 0.5, 0, TAU); g.fill(); g.stroke();
  }
  // 头（宽扁，青蛙感）
  g.fillStyle = body; g.strokeStyle = line;
  g.beginPath(); g.ellipse(cx, cy - S * 0.06, S * 0.36, S * 0.27, 0, 0, TAU); g.fill(); g.stroke();
  // 眼包
  for (const sx of [-1, 1]){
    g.beginPath(); g.arc(cx + sx * S * 0.20, cy - S * 0.27, S * 0.115, 0, TAU); g.fillStyle = body; g.fill(); g.stroke();
    g.fillStyle = '#26323a'; g.beginPath(); g.arc(cx + sx * S * 0.20, cy - S * 0.265, S * 0.058, 0, TAU); g.fill();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(cx + sx * S * 0.20 - S * 0.02, cy - S * 0.285, S * 0.02, 0, TAU); g.fill();
    g.beginPath(); g.arc(cx + sx * S * 0.20 + S * 0.018, cy - S * 0.245, S * 0.01, 0, TAU); g.fill();
  }
  // 腮红、嘴
  g.fillStyle = 'rgba(255,140,170,.55)';
  for (const sx of [-1, 1]){ g.beginPath(); g.ellipse(cx + sx * S * 0.25, cy - S * 0.03, S * 0.055, S * 0.032, 0, 0, TAU); g.fill(); }
  g.strokeStyle = '#4a5f3e'; g.lineWidth = lw * 1.1;
  g.beginPath(); g.moveTo(cx - S * 0.10, cy - S * 0.045); g.quadraticCurveTo(cx - S * 0.05, cy + S * 0.02, cx, cy - S * 0.03); g.quadraticCurveTo(cx + S * 0.05, cy + S * 0.02, cx + S * 0.10, cy - S * 0.045); g.stroke();
  g.fillStyle = '#4a5f3e'; for (const sx of [-1, 1]){ g.beginPath(); g.arc(cx + sx * S * 0.025, cy - S * 0.115, S * 0.008, 0, TAU); g.fill(); }
  // 红围巾
  if (o.scarf){
    g.save(); g.strokeStyle = '#8f1d31'; g.lineWidth = lw;
    const sc = (x, y, w, h, r, col) => { g.save(); g.translate(x, y); g.rotate(r); g.fillStyle = col; g.beginPath(); g.rect(-w / 2, -h / 2, w, h); g.fill(); g.stroke(); g.restore(); };
    g.fillStyle = '#d92f48';
    g.beginPath(); g.ellipse(cx, cy + S * 0.145, S * 0.32, S * 0.065, 0, 0, TAU); g.fill(); g.stroke();
    g.strokeStyle = '#fff'; g.lineWidth = lw * 1.5;
    for (let k = -3; k <= 3; k++){ g.beginPath(); g.moveTo(cx + k * S * 0.085, cy + S * 0.095); g.lineTo(cx + k * S * 0.085 + S * 0.01, cy + S * 0.20); g.stroke(); }
    g.strokeStyle = '#8f1d31'; g.lineWidth = lw;
    sc(cx + S * 0.20, cy + S * 0.26, S * 0.12, S * 0.24, -0.2, '#d92f48');
    g.fillStyle = '#fff'; g.fillRect(cx + S * 0.17, cy + S * 0.31, S * 0.11, S * 0.025);
    g.restore();
  }
  // 红色圆框眼镜
  if (o.glasses){
    g.strokeStyle = '#d42a43'; g.lineWidth = lw * 1.9; g.fillStyle = 'rgba(255,200,210,.25)';
    for (const sx of [-1, 1]){ g.beginPath(); g.arc(cx + sx * S * 0.20, cy - S * 0.265, S * 0.098, 0, TAU); g.fill(); g.stroke(); }
    g.beginPath(); g.moveTo(cx - S * 0.102, cy - S * 0.27); g.quadraticCurveTo(cx, cy - S * 0.30, cx + S * 0.102, cy - S * 0.27); g.stroke();
    g.beginPath(); g.moveTo(cx - S * 0.298, cy - S * 0.27); g.lineTo(cx - S * 0.35, cy - S * 0.22); g.moveTo(cx + S * 0.298, cy - S * 0.27); g.lineTo(cx + S * 0.35, cy - S * 0.22); g.stroke();
  }
  // 圣诞帽
  if (o.hat){
    g.save(); g.translate(cx - S * 0.01, cy - S * 0.37); g.rotate(-0.14);
    g.fillStyle = '#d92f48'; g.strokeStyle = '#8f1d31'; g.lineWidth = lw;
    g.beginPath(); g.moveTo(-S * 0.25, 0); g.bezierCurveTo(-S * 0.22, -S * 0.25, S * 0.02, -S * 0.34, S * 0.30, -S * 0.12); g.bezierCurveTo(S * 0.29, -S * 0.04, S * 0.27, -S * 0.01, S * 0.25, 0); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = '#fff'; g.strokeStyle = '#d9dbe6';
    g.beginPath(); g.ellipse(0, 0, S * 0.27, S * 0.05, 0, 0, TAU); g.fill(); g.stroke();
    g.beginPath(); g.arc(S * 0.31, -S * 0.12, S * 0.055, 0, TAU); g.fill(); g.stroke();
    g.restore();
  }
}
const FROG_LOOKS = [
  { hat: true, glasses: true,  caption: 'Merry Christmas ♡' },
  { hat: true, suit: true, sack: true, caption: 'Ho Ho Ho ~' },
  { hat: true, scarf: true, caption: '暖暖的圣诞 ✨' }
];
function polaroidCanvas(look, userImg){
  const W = 560, H = 680, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  // 白色相纸 + 极淡的奶油渐变
  const paper = g.createLinearGradient(0, 0, 0, H); paper.addColorStop(0, '#fffefb'); paper.addColorStop(1, '#f6f1ea');
  g.fillStyle = paper; g.fillRect(0, 0, W, H);
  const px = 34, py = 34, pw = W - 68, ph = 500;
  g.save(); g.beginPath(); g.rect(px, py, pw, ph); g.clip();
  if (userImg){                                           // 用户自带照片：居中裁切
    const k = Math.max(pw / userImg.width, ph / userImg.height);
    g.drawImage(userImg, px + (pw - userImg.width * k) / 2, py + (ph - userImg.height * k) / 2, userImg.width * k, userImg.height * k);
  } else {
    const bg = g.createLinearGradient(0, py, 0, py + ph); bg.addColorStop(0, '#1b2a6b'); bg.addColorStop(0.6, '#4a3a8f'); bg.addColorStop(1, '#a45aa8');
    g.fillStyle = bg; g.fillRect(px, py, pw, ph);
    for (let i = 0; i < 70; i++){                         // 星点与飘雪
      g.fillStyle = `rgba(255,255,255,${Math.random() * 0.7 + 0.2})`; g.beginPath(); g.arc(px + Math.random() * pw, py + Math.random() * ph, Math.random() * 2.4 + 0.4, 0, TAU); g.fill();
    }
    for (let i = 0; i < 9; i++){                          // 虚化光斑
      const rx = px + Math.random() * pw, ry = py + Math.random() * ph * 0.7, rr = 14 + Math.random() * 30, gr = g.createRadialGradient(rx, ry, 0, rx, ry, rr);
      gr.addColorStop(0, ['rgba(255,220,120,.5)', 'rgba(255,150,200,.45)', 'rgba(150,200,255,.4)'][i % 3]); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.fillRect(rx - rr, ry - rr, rr * 2, rr * 2);
    }
    g.fillStyle = 'rgba(255,255,255,.9)'; g.beginPath(); g.ellipse(px + pw / 2, py + ph + 10, pw * 0.7, 90, 0, 0, TAU); g.fill();           // 雪地
    drawFrog(g, px + pw / 2, py + ph * 0.50, 440, look);
  }
  g.restore();
  g.fillStyle = 'rgba(0,0,0,.06)'; g.fillRect(px, py + ph - 3, pw, 3);
  g.fillStyle = '#6a5a63'; g.textAlign = 'center'; g.font = '600 44px "Segoe Script","Bradley Hand","Comic Sans MS","Songti SC",cursive';
  g.fillText(look.caption, W / 2, H - 52);
  return c;
}
function tryLoadImage(base){                              // dream/frogN.jpg / .png，没有就返回 null
  const load = src => new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src; });
  return load(base + '.jpg').then(r => r || load(base + '.png'));
}

/* ============ 主体 ============ */
let inst = null;
/* opts.photos：[{ img: 画布/图片, note: 备注 }]，作者在“管理照片”里为梦幻圣诞选中的照片（没有就用默认的青蛙拍立得）。
 * 音乐不在这里处理：dream.js 只会派发事件，由主页面切换音乐 ——
 *   'dream-restart'（开始 / 再看一遍）  'dream-closed'（关闭，主页面据此恢复首页音乐） */
export async function openDream(opts = {}){
  if (inst){ inst.restart(); return; }
  inst = new Dream(opts);
  await inst.init();
}
export function closeDream(){ if (inst){ inst.destroy(); inst = null; } }
function shortCaption(s){ s = (s || '').replace(/\s+/g, ' ').trim(); return s.length > 14 ? s.slice(0, 13) + '…' : s; }   // 相纸底部只放得下一行短字

class Dream {
  constructor(opts){ this.opts = opts || {}; }
  async init(){
    // ---- DOM ----
    const root = this.root = document.createElement('div');
    root.id = 'dream';
    root.innerHTML = `
      <canvas></canvas>
      <div class="dm-cap"></div>
      <button class="dm-btn dm-close">返回</button>
      <div class="dm-end"><button class="dm-btn dm-again">再看一遍</button><button class="dm-btn dm-back">返回圣诞树</button></div>`;
    const css = document.createElement('style');
    css.textContent = `
      #dream{position:fixed;inset:0;z-index:40;background:#050a24;opacity:0;transition:opacity .8s;touch-action:none}
      #dream.on{opacity:1}
      #dream canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
      .dm-cap{position:absolute;left:0;right:0;bottom:calc(4.5vh + env(safe-area-inset-bottom));text-align:center;color:#ffe9f5;font:400 clamp(15px,3.6vw,24px)/1.6 'Cinzel','Songti SC','STSong',serif;
        letter-spacing:.32em;text-shadow:0 0 14px rgba(255,150,210,.9),0 0 34px rgba(160,140,255,.55);opacity:0;transition:opacity 1s;pointer-events:none;padding:0 20px}
      .dm-cap.show{opacity:.95}
      .dm-btn{font:400 13px 'Cinzel','Songti SC',serif;letter-spacing:.2em;color:#ffd9ee;background:rgba(40,20,70,.4);border:1px solid rgba(255,170,220,.55);padding:10px 16px;cursor:pointer;
        backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);transition:all .25s}
      .dm-btn:hover,.dm-btn:active{background:rgba(255,150,210,.22);box-shadow:0 0 18px rgba(255,150,210,.4)}
      .dm-close{position:absolute;right:calc(16px + env(safe-area-inset-right));top:calc(14px + env(safe-area-inset-top))}
      .dm-end{position:absolute;left:0;right:0;bottom:calc(8vh + env(safe-area-inset-bottom));display:flex;gap:12px;justify-content:center;opacity:0;pointer-events:none;transition:opacity 1s}
      .dm-end.show{opacity:1;pointer-events:auto}`;
    root.prepend(css);
    document.body.appendChild(root);
    requestAnimationFrame(() => root.classList.add('on'));
    this.cap = root.querySelector('.dm-cap'); this.endBox = root.querySelector('.dm-end');
    root.querySelector('.dm-close').onclick = root.querySelector('.dm-back').onclick = () => closeDream();
    root.querySelector('.dm-again').onclick = () => this.restart();
    document.body.classList.add('dreaming');

    // ---- 渲染器 / 场景 ----
    const canvas = root.querySelector('canvas');
    const renderer = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.pr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2);
    renderer.setPixelRatio(this.pr);
    const scene = this.scene = new THREE.Scene();
    scene.background = this.makeBackdrop();
    const camera = this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
    camera.position.set(0, 1.2, 17); camera.lookAt(0, 0.6, 0);

    const composer = this.composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.7, 0.55, 0.3);
    composer.addPass(this.bloom);
    composer.addPass(new OutputPass());

    // ---- 粒子 ----
    const sh = buildShapes();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(sh.P0, 3));
    geo.setAttribute('p1', new THREE.BufferAttribute(sh.P1, 3)); geo.setAttribute('p2', new THREE.BufferAttribute(sh.P2, 3));
    geo.setAttribute('c0', new THREE.BufferAttribute(sh.C0, 3)); geo.setAttribute('c1', new THREE.BufferAttribute(sh.C1, 3)); geo.setAttribute('c2', new THREE.BufferAttribute(sh.C2, 3));
    const aS = new Float32Array(N * 3); for (let i = 0; i < N; i++){ aS[i*3] = sh.S0[i]; aS[i*3+1] = sh.S1[i]; aS[i*3+2] = sh.S2[i]; }
    geo.setAttribute('aS', new THREE.BufferAttribute(aS, 3));
    geo.setAttribute('aR', new THREE.BufferAttribute(sh.R, 4));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 80);
    this.uni = { uTime: { value: 0 }, uK: { value: 0 }, uFrom: { value: 2 }, uTo: { value: 2 }, uPx: { value: 800 }, uBright: { value: 1 }, uHeart: { value: 1 }, uPix: { value: this.pr }, uTex: { value: glowTexture(false) } };
    const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uni, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.group = new THREE.Group(); this.group.add(new THREE.Points(geo, mat)); scene.add(this.group);

    // ---- 背景：闪烁星点 + 流星 ----
    this.buildStars(); this.buildMeteors();

    // ---- 拍立得 ----
    this.photoGroup = new THREE.Group(); scene.add(this.photoGroup);
    this.polas = [];
    // 照片来源：优先用作者选中的照片；一张都没选就用默认的 3 张青蛙拍立得
    const mine = (this.opts.photos || []).slice(0, 10);
    const imgs = mine.length ? mine.map(p => p.img) : await Promise.all([1, 2, 3].map(i => tryLoadImage('./dream/frog' + i)));
    const looks = mine.length ? mine.map(p => ({ caption: shortCaption(p.note) })) : FROG_LOOKS;
    // 时间轴按张数伸缩：≤3 张每张 3.7 秒；更多张则每张最短 2.6 秒。照片阶段变长/变短多少，后面的“重组成树、回归星空”就顺延/提前多少
    this.nPol = looks.length;
    this.each = this.nPol <= 3 ? T.photos.each : Math.max(2.6, T.photos.each * T.photos.count / this.nPol);
    this.photoLen = this.nPol * this.each;
    this.shift = this.photoLen - T.photos.count * T.photos.each;
    looks.forEach((look, i) => {
      const tex = new THREE.CanvasTexture(polaroidCanvas(look, imgs[i])); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 5.1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, color: new THREE.Color(0.58, 0.58, 0.58), depthWrite: false }));
      // 相纸背后的柔光
      const halo = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 7.4), new THREE.MeshBasicMaterial({ map: this.haloTex || (this.haloTex = glowTexture(false)), transparent: true, opacity: 0, color: new THREE.Color(1, 0.55, 0.85), blending: THREE.AdditiveBlending, depthWrite: false }));
      halo.position.z = -0.05; m.add(halo); m.userData.halo = halo;
      m.visible = false; this.photoGroup.add(m); this.polas.push(m);
    });

    // ---- 事件 ----
    this.onResize = () => this.resize(); window.addEventListener('resize', this.onResize); this.resize();
    this.onKey = e => { if (e.key === 'Escape') closeDream(); }; window.addEventListener('keydown', this.onKey);
    this.restart();
    this.last = performance.now(); this.alive = true;
    const loop = now => { if (!this.alive) return; this.raf = requestAnimationFrame(loop); const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now; this.tick(dt); };
    this.raf = requestAnimationFrame(loop);
  }

  makeBackdrop(){                                          // 深蓝夜空渐变 + 粉紫星云
    const c = document.createElement('canvas'); c.width = 512; c.height = 1024; const g = c.getContext('2d');
    const lg = g.createLinearGradient(0, 0, 0, 1024); lg.addColorStop(0, '#040824'); lg.addColorStop(0.55, '#0b1445'); lg.addColorStop(1, '#241a5e');
    g.fillStyle = lg; g.fillRect(0, 0, 512, 1024);
    const blob = (x, y, r, col) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 512, 1024); };
    blob(120, 780, 300, 'rgba(150,60,170,.30)'); blob(420, 520, 260, 'rgba(60,90,220,.22)'); blob(260, 980, 320, 'rgba(255,110,190,.18)'); blob(380, 120, 240, 'rgba(90,60,190,.20)');
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  buildStars(){
    const M = isMobile ? 500 : 1100, pos = new Float32Array(M * 3), ph = new Float32Array(M), sz = new Float32Array(M);
    for (let i = 0; i < M; i++){
      pos[i*3] = rnd(-70, 70); pos[i*3+1] = rnd(-38, 44); pos[i*3+2] = rnd(-70, -14);
      ph[i] = Math.random(); sz[i] = Math.random() < 0.08 ? rnd(0.9, 1.5) : rnd(0.25, 0.7);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aPh', new THREE.BufferAttribute(ph, 1)); g.setAttribute('aSz', new THREE.BufferAttribute(sz, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 200);
    this.starUni = { uTime: { value: 0 }, uPx: { value: 800 }, uTex: { value: glowTexture(true) } };
    this.stars = new THREE.Points(g, new THREE.ShaderMaterial({ vertexShader: STAR_VERT, fragmentShader: STAR_FRAG, uniforms: this.starUni, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.scene.add(this.stars);
  }
  buildMeteors(){                                          // 3 颗流星轮流划过，每颗带 26 个点的拖尾
    this.MET = 3; this.TRAIL = 26; const M = this.MET * this.TRAIL;
    const pos = new Float32Array(M * 3), ph = new Float32Array(M), sz = new Float32Array(M);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aPh', new THREE.BufferAttribute(ph, 1)); g.setAttribute('aSz', new THREE.BufferAttribute(sz, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 200);
    const mat = new THREE.ShaderMaterial({
      vertexShader: `attribute float aPh; attribute float aSz; uniform float uPx; varying float vA;
        void main(){ vA = aPh; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * mv; gl_PointSize = clamp(aSz * uPx / -mv.z, 0.0, 40.0); }`,
      fragmentShader: `uniform sampler2D uTex; varying float vA; void main(){ float g = texture2D(uTex, gl_PointCoord).a * vA; if (g < 0.01) discard; gl_FragColor = vec4(vec3(1.0,0.92,0.95) * g * 1.6, g); }`,
      uniforms: { uPx: this.starUni.uPx, uTex: { value: glowTexture(true) } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    this.meteors = []; for (let i = 0; i < this.MET; i++) this.meteors.push({ life: 0, wait: 1.5 + i * 2.2, p: new THREE.Vector3(), v: new THREE.Vector3() });
    this.meteorPts = new THREE.Points(g, mat); this.scene.add(this.meteorPts);
  }
  updateMeteors(dt){
    const pos = this.meteorPts.geometry.attributes.position, ph = this.meteorPts.geometry.attributes.aPh, sz = this.meteorPts.geometry.attributes.aSz;
    this.meteors.forEach((m, mi) => {
      if (m.life <= 0){
        m.wait -= dt;
        if (m.wait <= 0){                                  // 发射：从右上往左下
          m.life = m.max = rnd(0.9, 1.5); m.p.set(rnd(-10, 40), rnd(14, 30), rnd(-30, -16));
          m.v.set(rnd(-30, -22), rnd(-15, -10), 0);
        }
      } else { m.life -= dt; m.p.addScaledVector(m.v, dt); if (m.life <= 0) m.wait = rnd(1.5, 4.5); }
      for (let j = 0; j < this.TRAIL; j++){
        const i = mi * this.TRAIL + j, f = j / this.TRAIL, on = m.life > 0;
        const fade = on ? Math.min(1, m.life * 3, (m.max - m.life) * 4) : 0;
        pos.setXYZ(i, m.p.x - m.v.x * f * 0.12, m.p.y - m.v.y * f * 0.12, m.p.z);
        ph.setX(i, fade * Math.pow(1 - f, 1.6)); sz.setX(i, 0.55 * (1 - f * 0.7));
      }
    });
    pos.needsUpdate = ph.needsUpdate = sz.needsUpdate = true;
  }

  resize(){
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false); this.composer.setSize(w, h); this.composer.setPixelRatio?.(this.pr);
    this.camera.aspect = w / h;
    // 竖屏时把相机拉远，保证树与爱心完整入镜
    const need = 13.5, fovV = THREE.MathUtils.degToRad(this.camera.fov), hFov = 2 * Math.atan(Math.tan(fovV / 2) * this.camera.aspect);
    const dist = Math.max(17, need / Math.tan(Math.min(fovV, hFov) / 2) * 0.52);
    this.camera.position.z = dist; this.camera.updateProjectionMatrix();
    const px = h * this.pr / (2 * Math.tan(fovV / 2));
    this.uni.uPx.value = px; this.starUni.uPx.value = px;
    this.baseDist = dist;
  }

  restart(){
    this.t = 0; this.spin = 0; this.shown = new Set(); this.cap.classList.remove('show'); this.endBox.classList.remove('show');
    this.uni.uFrom.value = STATE_SPACE; this.uni.uTo.value = STATE_SPACE; this.uni.uK.value = 1;
    this.polas.forEach(p => { p.visible = false; });
    this.seg = null;
    window.dispatchEvent(new Event('dream-restart'));         // 通知主页面：从头开始（梦幻圣诞有自己的音乐时，从头播放）
  }
  setCaption(txt){ if (txt === this.capTxt) return; this.capTxt = txt; this.cap.classList.remove('show'); if (txt) setTimeout(() => { if (this.capTxt === txt){ this.cap.textContent = txt; this.cap.classList.add('show'); } }, 350); }

  tick(dt){
    this.t += dt; const raw = this.t, u = this.uni;
    // raw = 真实经过的时间（用于连续的动画：闪烁、摇摆、镜头漂移）；t = 映射到原时间轴 T 上的时间（用于判断当前处在哪一段）
    const pEnd = T.photos.at + this.photoLen;
    const t = raw < pEnd ? Math.min(raw, T.toTree.at - 0.02) : raw - this.shift;
    u.uTime.value = raw; this.starUni.uTime.value = raw;
    // ---- 当前形态段 ----
    const segs = [T.gather, T.toHeart, T.toTree, T.fade];
    let from = STATE_SPACE, to = STATE_SPACE, k = 1, label = '';
    for (const s of segs){
      if (t >= s.at){ from = s.from; to = s.to; k = clamp((t - s.at) / s.dur, 0, 1); label = s.label; }
    }
    // 动画完全结束后的"静止态"：k=1 → 目标形态
    if (t >= T.tree1.at && t < T.toHeart.at) label = T.tree1.label;
    if (t >= T.tree2.at && t < T.fade.at) label = T.tree2.label;
    if (t >= T.photos.at && t < T.toTree.at) label = '';
    u.uFrom.value = from; u.uTo.value = to; u.uK.value = k;
    this.setCaption(t >= T.heart.at && t < T.photos.at ? '' : label);

    // ---- 全局权重（决定旋转姿态 / 照片时亮度） ----
    const ks = sstep(k), w = [0, 0, 0]; w[from] += 1 - ks; w[to] += ks;
    const photoPhase = raw >= T.photos.at - 0.3 && raw < pEnd ? 1 : 0;
    this.pp = (this.pp || 0) + (photoPhase - (this.pp || 0)) * (1 - Math.exp(-dt * 3.2));
    // 树态绕 Y 旋转；爱心态摆回正面并轻轻摇摆（保持立体感）；星空态缓慢自转
    this.spin += dt * (0.42 * w[0] + 0.05 * w[2]);
    const wob = Math.sin(raw * 0.7) * 0.42;
    const front = Math.round(this.spin / TAU) * TAU + wob;
    this.group.rotation.y = this.spin * (1 - w[1]) + front * w[1];
    this.group.position.set(0, 0, -this.pp * 2.4);       // 拍照时爱心后退，给照片让位
    u.uBright.value = 1 - this.pp * 0.42;
    u.uHeart.value = 1;
    this.bloom.strength = 1.0 - this.pp * 0.4; this.bloom.threshold = 0.3 + this.pp * 0.38;
    // 相机轻微漂移，增强 3D 视差
    this.camera.position.x = Math.sin(raw * 0.25) * 0.8; this.camera.position.y = 1.2 + Math.sin(raw * 0.19) * 0.3; this.camera.lookAt(0, 0.6, 0);
    this.stars.rotation.y = Math.sin(raw * 0.05) * 0.04;

    // ---- 拍立得：依次弹出 / 切换 ----
    const ph = T.photos;
    this.polas.forEach((m, i) => {
      const s0 = ph.at + i * this.each, a = raw - s0;                  // 本张开始后的时间（按真实时间；每张时长 this.each 随张数变化）
      const inDur = 0.9, outDur = 0.7, hold = this.each - 0.35;        // 下一张提前 0.35 秒开始弹出，视觉上衔接
      let sc = 0, op = 0, ox = 0, oy = 0, rz = 0;
      if (a > 0 && a < hold + outDur){
        if (a < inDur){ const e = a / inDur, bk = 1 + 1.7 * Math.pow(e - 1, 3) + 0.7 * Math.pow(e - 1, 2); sc = bk; op = clamp(e * 2.2, 0, 1); }   // 回弹缩放（easeOutBack）
        else if (a < hold){ sc = 1; op = 1; }
        else { const e = (a - hold) / outDur; sc = 1 + e * 0.25; op = 1 - sstep(e); oy = e * 1.2; }
        const side = ((i % 3) - 1) * 0.55;                             // 每三张一组：略错开 左、中、右
        ox = side * 1.0; rz = [-0.10, 0.07, -0.05][i % 3];
        const floatY = Math.sin(raw * 1.3 + i * 2) * 0.12;
        m.position.set(ox, 0.3 + oy + floatY, 2.2 + (a < inDur ? (1 - a / inDur) * -2.5 : 0));
        m.rotation.set(Math.sin(raw * 0.8 + i) * 0.05, Math.sin(raw * 0.6 + i * 1.7) * 0.10, rz + (a < inDur ? (1 - a / inDur) * 0.5 : 0));
        m.scale.setScalar(Math.max(0.001, sc) * 1.3 * (isMobile && this.camera.aspect < 0.8 ? 0.82 : 1));
        m.material.opacity = op; m.userData.halo.material.opacity = op * 0.22; m.visible = true;
        if (!this.shown.has(i)){ this.shown.add(i); this.popBurst(); }
      } else m.visible = false;
    });
    this.photoBurst && this.updateBurst(dt);

    this.updateMeteors(dt);
    // ---- 结束 ----
    this.endBox.classList.toggle('show', t > T.end.at);
    this.composer.render();
  }
  /* 照片弹出时的小星星迸发（复用一个小粒子池） */
  popBurst(){
    if (!this.photoBurst){
      const M = 90, g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(M * 3), 3)); g.setAttribute('aPh', new THREE.BufferAttribute(new Float32Array(M), 1)); g.setAttribute('aSz', new THREE.BufferAttribute(new Float32Array(M).fill(0.5), 1));
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 200);
      this.photoBurst = new THREE.Points(g, this.meteorPts.material); this.scene.add(this.photoBurst);
      this.bv = Array.from({ length: M }, () => new THREE.Vector3()); this.bl = new Float32Array(M);
    }
    const pos = this.photoBurst.geometry.attributes.position;
    for (let i = 0; i < this.bl.length; i++){ pos.setXYZ(i, 0, 0.3, 2.2); const a = rnd(0, TAU), s = rnd(2, 7); this.bv[i].set(Math.cos(a) * s, Math.sin(a) * s, rnd(-1, 2)); this.bl[i] = rnd(0.7, 1.4); }
  }
  updateBurst(dt){
    const g = this.photoBurst.geometry, pos = g.attributes.position, ph = g.attributes.aPh;
    for (let i = 0; i < this.bl.length; i++){
      if (this.bl[i] > 0){ this.bl[i] -= dt; pos.setXYZ(i, pos.getX(i) + this.bv[i].x * dt, pos.getY(i) + this.bv[i].y * dt, pos.getZ(i) + this.bv[i].z * dt); this.bv[i].multiplyScalar(1 - dt * 1.8); ph.setX(i, clamp(this.bl[i], 0, 1)); }
      else ph.setX(i, 0);
    }
    pos.needsUpdate = ph.needsUpdate = true;
  }

  destroy(){
    this.alive = false; cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize); window.removeEventListener('keydown', this.onKey);
    this.scene.traverse(o => { o.geometry?.dispose?.(); const m = o.material; if (m){ (Array.isArray(m) ? m : [m]).forEach(x => { x.map?.dispose?.(); x.dispose?.(); }); } });
    this.composer.dispose?.(); this.renderer.dispose();
    this.root.classList.remove('on');
    document.body.classList.remove('dreaming');
    window.dispatchEvent(new Event('dream-closed'));          // 通知主页面：已关闭（恢复首页音乐）
    setTimeout(() => this.root.remove(), 800);
  }
}

// 供测试 / 直达：?dream=1 自动开始
window.__dream = { open: openDream, close: closeDream, seek: t => { if (inst && inst.alive) inst.t = t; } };
