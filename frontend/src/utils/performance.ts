/**
 * 设备性能检测：在应用启动时检测低端设备，为 <html> 添加 low-perf class，
 * CSS 中通过 .low-perf 选择器降级 backdrop-blur / blur 等高开销效果。
 */

function detectGPU(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return false;
    const debugInfo = (gl as WebGLRenderingContext).getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      const renderer = (gl as WebGLRenderingContext).getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      // SwiftShader / llvmpipe / Software 等软件渲染器表示无真实 GPU
      return !/SwiftShader|llvmpipe|Software/.test(renderer);
    }
    return true;
  } catch {
    return false;
  }
}

export function applyPerfClass(): void {
  const cores = navigator.hardwareConcurrency || 8;
  const memory = (navigator as any).deviceMemory || 8;
  const gpuAvailable = detectGPU();

  const isLowEnd = cores <= 4 || memory <= 4 || !gpuAvailable;

  if (isLowEnd) {
    document.documentElement.classList.add('low-perf');
  }
}