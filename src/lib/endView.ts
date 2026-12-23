import type { WebGLRenderer } from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export function endView(controls: OrbitControls, renderer: WebGLRenderer) {
  const held = controls as unknown as Record<"_interceptControlDown" | "_interceptControlUp", EventListener>;
  document.removeEventListener("keydown", held._interceptControlDown, { capture: true });
  document.removeEventListener("keyup", held._interceptControlUp, { capture: true });
  controls.dispose();
  renderer.dispose();
  renderer.forceContextLoss();
  renderer.domElement.remove();
}
