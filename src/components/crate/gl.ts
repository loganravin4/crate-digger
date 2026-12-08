import type * as THREE from "three";

// CPU rasterizers that browsers fall back to when there's no usable GPU. They still pass
// failIfMajorPerformanceCaveat, so the renderer name is the only reliable tell.
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

/**
 * Throws when WebGL is running on the CPU. The scenes render every frame, which there takes the
 * whole main thread and freezes the page, so callers catch this and show their no-3D fallback.
 */
export function requireGpu(renderer: THREE.WebGLRenderer) {
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "");
  if (SOFTWARE.test(name)) {
    renderer.dispose();
    throw new Error(`WebGL is software-rendered (${name})`);
  }
}
