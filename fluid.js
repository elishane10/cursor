/* WebGL Fluid Cursor Trail - full corrected version */

const canvas = document.getElementById('fluid');
const gl = canvas.getContext('webgl', { premultipliedAlpha: false });
if (!gl) alert('WebGL not supported');

const DPR = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
const simScale = 1; // run at full resolution (fixes box)

function resize() {
  const w = Math.floor(window.innerWidth * DPR);
  const h = Math.floor(window.innerHeight * DPR);
  if (canvas.width === w && canvas.height === h) return;
  canvas.width = w;
  canvas.height = h;
  canvas.style.width = `${window.innerWidth}px`;
  canvas.style.height = `${window.innerHeight}px`;
  rebuildTargets();
}
window.addEventListener('resize', resize);

/* ---------- GL helpers ---------- */
function makeShader(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.error(gl.getShaderInfoLog(s));
    throw new Error('shader compile failed');
  }
  return s;
}
function makeProgram(vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, makeShader(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, makeShader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(p));
    throw new Error('program link failed');
  }
  return p;
}
function makeTarget(w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0,
    gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fb, w, h };
}
function pingpong(w, h) {
  const a = makeTarget(w, h), b = makeTarget(w, h);
  return { read: a, write: b, swap(){ [this.read,this.write] = [this.write,this.read]; } };
}

/* ---------- Fullscreen quad ---------- */
const vs = `
  attribute vec2 a_pos; varying vec2 v_uv;
  void main(){ v_uv = a_pos*0.5+0.5; gl_Position = vec4(a_pos,0.0,1.0); }
`;
const quad = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, quad);
gl.bufferData(gl.ARRAY_BUFFER,
  new Float32Array([-1,-1, 1,-1, -1,1, 1,1]),
  gl.STATIC_DRAW);

/* ---------- Shaders ---------- */
const common = `
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_texel;
vec2 decodeVec(vec4 t){ return (t.xy*2.0-1.0); }
vec4 encodeVec(vec2 v){ return vec4(v*0.5+0.5, 0.5, 1.0); }
float decode(float t){ return t*2.0-1.0; }
float encode(float v){ return v*0.5+0.5; }
`;

const fsCopy = `
${common}
uniform sampler2D u_tex;
uniform float u_fade;
void main(){
  vec4 c = texture2D(u_tex, v_uv);
  gl_FragColor = vec4(c.rgb * u_fade, 1.0);
}
`;

const fsAdvect = `
${common}
uniform sampler2D u_velocity;
uniform sampler2D u_source;
uniform float u_dt;
uniform float u_dissipation;
void main(){
  vec2 vel = decodeVec(texture2D(u_velocity, v_uv));
  vec2 coord = v_uv - u_dt * vel;
  vec4 src = texture2D(u_source, coord);
  gl_FragColor = vec4(src.rgb * u_dissipation, 1.0);
}
`;

const fsDivergence = `
${common}
uniform sampler2D u_velocity;
void main(){
  vec2 L = decodeVec(texture2D(u_velocity, v_uv - vec2(u_texel.x, 0.0)));
  vec2 R = decodeVec(texture2D(u_velocity, v_uv + vec2(u_texel.x, 0.0)));
  vec2 B = decodeVec(texture2D(u_velocity, v_uv - vec2(0.0, u_texel.y)));
  vec2 T = decodeVec(texture2D(u_velocity, v_uv + vec2(0.0, u_texel.y)));
  float div = (R.x - L.x + T.y - B.y) * 0.5;
  gl_FragColor = vec4(vec3(encode(div)), 1.0);
}
`;

const fsJacobi = `
${common}
uniform sampler2D u_pressure;
uniform sampler2D u_divergence;
void main(){
  float L = decode(texture2D(u_pressure, v_uv - vec2(u_texel.x, 0.0)).r);
  float R = decode(texture2D(u_pressure, v_uv + vec2(u_texel.x, 0.0)).r);
  float B = decode(texture2D(u_pressure, v_uv - vec2(0.0, u_texel.y)).r);
  float T = decode(texture2D(u_pressure, v_uv + vec2(0.0, u_texel.y)).r);
  float D = decode(texture2D(u_divergence, v_uv).r);
  float p = (L + R + B + T - D) * 0.25;
  gl_FragColor = vec4(vec3(encode(p)), 1.0);
}
`;

const fsGradientSub = `
${common}
uniform sampler2D u_velocity;
uniform sampler2D u_pressure;
void main(){
  float L = decode(texture2D(u_pressure, v_uv - vec2(u_texel.x, 0.0)).r);
  float R = decode(texture2D(u_pressure, v_uv + vec2(u_texel.x, 0.0)).r);
  float B = decode(texture2D(u_pressure, v_uv - vec2(0.0, u_texel.y)).r);
  float T = decode(texture2D(u_pressure, v_uv + vec2(0.0, u_texel.y)).r);
  vec2 grad = vec2(R - L, T - B) * 0.5;
  vec2 vel = decodeVec(texture2D(u_velocity, v_uv)) - grad;
  gl_FragColor = encodeVec(vel);
}
`;

const fsSplatDye = `
precision mediump float; varying vec2 v_uv;
uniform sampler2D u_target;
uniform vec2 u_point;
uniform vec3 u_color;
uniform float u_radius;
void main(){
  vec2 d = v_uv - u_point;
  float r = exp(-dot(d,d)/u_radius);
  vec4 base = texture2D(u_target, v_uv);
  gl_FragColor = vec4(base.rgb + u_color * r, 1.0);
}
`;

const fsSplatVel = `
${common}
uniform sampler2D u_velocity;
uniform vec2 u_point;
uniform vec2 u_force;
uniform float u_radius;
void main(){
  vec2 d = v_uv - u_point;
  float r = exp(-dot(d,d)/u_radius);
  vec2 vel = decodeVec(texture2D(u_velocity, v_uv));
  vel += u_force * r;
  gl_FragColor = encodeVec(vel);
}
`;

const fsDisplay = `
precision mediump float; varying vec2 v_uv;
uniform sampler2D u_tex;
void main(){
  vec4 col = texture2D(u_tex, v_uv);
  gl_FragColor = vec4(col.rgb, 1.0);
}
`;

/* ---------- Programs ---------- */
function buildPrograms() {
  copyPrg      = makeProgram(vs, fsCopy);
  advectPrg    = makeProgram(vs, fsAdvect);
  divPrg       = makeProgram(vs, fsDivergence);
  jacobiPrg    = makeProgram(vs, fsJacobi);
  gradSubPrg   = makeProgram(vs, fsGradientSub);
  splatDyePrg  = makeProgram(vs, fsSplatDye);
  splatVelPrg  = makeProgram(vs, fsSplatVel);
  displayPrg   = makeProgram(vs, fsDisplay);
}
let copyPrg, advectPrg, divPrg, jacobiPrg, gradSubPrg,
    splatDyePrg, splatVelPrg, displayPrg;
buildPrograms();

function bindQuad(program) {
  gl.useProgram(program);
  const loc = gl.getAttribLocation(program, 'a_pos');
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
}

/* ---------- Render targets ---------- */
let W=0,H=0, texel;
let dye, velocity, pressure, divergence;
function rebuildTargets() {
  W = canvas.width;
  H = canvas.height;
  texel = [1/W, 1/H];

  dye = pingpong(W,H);
  velocity = pingpong(W,H);
  pressure = pingpong(W,H);
  divergence = makeTarget(W,H);

  // initialize transparent
  gl.bindFramebuffer(gl.FRAMEBUFFER, dye.write.fb);
  gl.viewport(0,0,W,H);
  gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT);

  gl.bindFramebuffer(gl.FRAMEBUFFER, velocity.write.fb);
  gl.clearColor(0.5,0.5,0.5,0); gl.clear(gl.COLOR_BUFFER_BIT);

  gl.bindFramebuffer(gl.FRAMEBUFFER, pressure.write.fb);
  gl.clearColor(0.5,0.5,0.5,0); gl.clear(gl.COLOR_BUFFER_BIT);

  dye.swap(); velocity.swap(); pressure.swap();
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
}

/* ---------- Utilities ---------- */
function setTex(unit, tex, uniform, program){
  const loc = gl.getUniformLocation(program, uniform);
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1i(loc, unit);
}
function drawTo(target){
  gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
  const w = target ? target.w : canvas.width;
  const h = target ? target.h : canvas.height;
  gl.viewport(0,0,w,h);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

/* ---------- Mouse input ---------- */
const pointer = { x:0.5, y:0.5, dx:0, dy:0, down:false };
function evtToUV(e){
  const r = canvas.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  const y = 1 - (e.clientY - r.top) / r.height;
  return [x,y];
}
window.addEventListener('mousemove', e=>{
  const [x,y] = evtToUV(e);
  pointer.dx = x - pointer.x;
  pointer.dy = y - pointer.y;
  pointer.x = x; pointer.y = y;
});
window.addEventListener('mousedown', ()=> pointer.down = true);
window.addEventListener('mouseup', ()=> pointer.down = false);

/* ---------- Simulation params ---------- */
const dt = 1/60;
const iterations = 18;
const dyeDissipation = 0.985;
const velDissipation = 0.995;

/* ---------- Simulation ---------- */
function step() {
  // advect velocity
  bindQuad(advectPrg);
  gl.uniform2fv(gl.getUniformLocation(advectPrg, 'u_texel'), texel);
  gl.uniform1f(gl.getUniformLocation(advectPrg, 'u_dt'), dt);
  gl.uniform1f(gl.getUniformLocation(advectPrg, 'u_dissipation'), velDissipation);
  setTex(0, velocity.read.tex, 'u_velocity', advectPrg);
  setTex(1, velocity.read.tex, 'u_source', advectPrg);
  drawTo(velocity.write); velocity.swap();

  // splats
  if (pointer.down || (Math.hypot(pointer.dx, pointer.dy) > 0.0002)) {
    const radius = 0.0025;
    // velocity splat
    bindQuad(splatVelPrg);
    setTex(0, velocity.read.tex, 'u_velocity', splatVelPrg);
    gl.uniform2f(gl.getUniformLocation(splatVelPrg,'u_point'), pointer.x, pointer.y);
    gl.uniform2f(gl.getUniformLocation(splatVelPrg,'u_force'),
      pointer.dx*12.0, pointer.dy*12.0);
    gl.uniform1f(gl.getUniformLocation(splatVelPrg,'u_radius'), radius);
    drawTo(velocity.write); velocity.swap();

    // dye splat
    bindQuad(splatDyePrg);
    setTex(0, dye.read.tex, 'u_target', splatDyePrg);
    gl.uniform2f(gl.getUniformLocation(splatDyePrg,'u_point'), pointer.x, pointer.y);
    const t = performance.now()*0.001;
    const col = [0.5+0.5*Math.sin(t*1.7), 0.5+0.5*Math.cos(t*1.1), 1.0];
    gl.uniform3fv(gl.getUniformLocation(splatDyePrg,'u_color'), col);
    gl.uniform1f(gl.getUniformLocation(splatDyePrg,'u_radius'), radius*1.2);
    drawTo(dye.write); dye.swap();
  }

  // divergence
  bindQuad(divPrg);
  gl.uniform2fv(gl.getUniformLocation(divPrg, 'u_texel'), texel);
  setTex(0, velocity.read.tex, 'u_velocity', divPrg);
  drawTo(divergence);

  // pressure solve
  bindQuad(jacobiPrg);
  gl.uniform2fv(gl.getUniformLocation(jacobiPrg,'u_texel'), texel);
  for (let i=0;i<iterations;i++){
    setTex(0, pressure.read.tex, 'u_pressure', jacobiPrg);
    setTex(1, divergence.tex, 'u_divergence', jacobiPrg);
    drawTo(pressure.write); pressure.swap();
  }

  // subtract gradient
  bindQuad(gradSubPrg);
  gl.uniform2fv(gl.getUniformLocation(gradSubPrg,'u_texel'), texel);
  setTex(0, velocity.read.tex, 'u_velocity', gradSubPrg);
  setTex(1, pressure.read.tex, 'u_pressure', gradSubPrg);
  drawTo(velocity.write); velocity.swap();

  // advect dye
  bindQuad(advectPrg);
  gl.uniform2fv(gl.getUniformLocation(advectPrg, 'u_texel'), texel);
  gl.uniform1f(gl.getUniformLocation(advectPrg, 'u_dt'), dt);
  gl.uniform1f(gl.getUniformLocation(advectPrg, 'u_dissipation'), dyeDissipation);
  setTex(0, velocity.read.tex, 'u_velocity', advectPrg);
  setTex(1, dye.read.tex, 'u_source', advectPrg);
  drawTo(dye.write); dye.swap();
}

/* ---------- Render ---------- */
function render() {
  step();
  bindQuad(displayPrg);
  setTex(0, dye.read.tex, 'u_tex', displayPrg);
  drawTo(null);
  requestAnimationFrame(render);
}

resize();
requestAnimationFrame(render);
