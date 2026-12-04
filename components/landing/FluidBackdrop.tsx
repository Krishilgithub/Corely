"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/*
 * A slow, flowing field of brand violets drawn by a small WebGL shader, with a fine dot grid on top.
 * Used full-bleed behind the hero and the closing call to action.
 *
 * - Renders at a fraction of the screen's resolution (it is soft by design), so it stays cheap.
 * - Pauses when it scrolls out of view or the tab is hidden.
 * - With reduced motion it draws one still frame.
 * - Without WebGL the CSS gradient on the wrapper shows instead.
 */

const VERT = `attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;

const FRAG = `
precision mediump float;
uniform vec2 r;
uniform float t;
uniform float seed;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.,1.)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*n(p);p=p*2.03+vec2(seed,1.7);a*=.5;}return v;}
void main(){
  vec2 uv=gl_FragCoord.xy/r;
  vec2 p=uv; p.x*=r.x/r.y;
  float tt=t*.045;
  vec2 q=vec2(fbm(vec2(p.x*.55+tt,p.y*2.4)),fbm(vec2(p.x*.55-tt*.8,p.y*2.4+3.1)));
  float f=fbm(vec2(p.x*.45,p.y*3.2)+q*1.7+vec2(tt*.7,-tt*.2));
  vec3 deep=vec3(.075,.04,.2);
  vec3 ink=vec3(.2,.1,.5);
  vec3 mid=vec3(.42,.2,.85);
  vec3 lilac=vec3(.74,.67,1.);
  vec3 sky=vec3(.52,.8,.99);
  vec3 c=mix(deep,ink,smoothstep(.15,.42,f));
  c=mix(c,mid,smoothstep(.38,.62,f));
  c=mix(c,lilac,smoothstep(.56,.8,f));
  c=mix(c,vec3(.95,.93,1.),smoothstep(.78,.96,f)*.55);
  c=mix(c,sky,smoothstep(.62,.95,q.y)*smoothstep(.45,.8,f)*.45);
  c*=mix(.72,1.06,clamp(uv.y*.55+uv.x*.35+.1,0.,1.));
  gl_FragColor=vec4(c,1.);
}`;

export default function FluidBackdrop({
  className,
  scale = 0.4,
  seed = 0,
  dots = true,
}: {
  className?: string;
  /** Fraction of CSS pixels to render at. The canvas is stretched and the shader is soft, so 0.3–0.5 is plenty. */
  scale?: number;
  /** Shifts the noise so two backdrops on one page don't look identical. */
  seed?: number;
  dots?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: false, powerPreference: "low-power" });
    if (!gl) return;

    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const uR = gl.getUniformLocation(prog, "r");
    const uT = gl.getUniformLocation(prog, "t");
    gl.uniform1f(gl.getUniformLocation(prog, "seed"), seed);

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let raf = 0;
    let visible = true;
    const start = performance.now() - seed * 9000;

    const resize = () => {
      const w = Math.max(1, Math.round(canvas.clientWidth * scale));
      const h = Math.max(1, Math.round(canvas.clientHeight * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
      gl.uniform2f(uR, w, h);
    };
    const draw = (now: number) => {
      gl.uniform1f(uT, (now - start) / 1000);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    const loop = (now: number) => {
      draw(now);
      raf = requestAnimationFrame(loop);
    };
    const run = () => {
      cancelAnimationFrame(raf);
      resize();
      if (reduce.matches || !visible || document.hidden) {
        draw(start + 24000);
        return;
      }
      raf = requestAnimationFrame(loop);
    };

    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      run();
    });
    io.observe(canvas);
    const ro = new ResizeObserver(run);
    ro.observe(canvas);
    document.addEventListener("visibilitychange", run);
    reduce.addEventListener("change", run);
    run();

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener("visibilitychange", run);
      reduce.removeEventListener("change", run);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, [scale, seed]);

  return (
    <div aria-hidden="true" className={cn("lp-fluid", className)}>
      <canvas ref={ref} className="lp-fluid__canvas" />
      {dots && <span className="lp-fluid__dots" />}
    </div>
  );
}
