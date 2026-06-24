Pinned Three.js 0.164.1 for offline/reliable loads (no CDN dependency).

Files:
- build/three.module.js
- examples/jsm/controls/OrbitControls.js

Refresh after Three.js upgrades:
  curl -fsSL "https://cdn.jsdelivr.net/npm/three@0.164.1/build/three.module.js" -o build/three.module.js
  curl -fsSL "https://cdn.jsdelivr.net/npm/three@0.164.1/examples/jsm/controls/OrbitControls.js" -o examples/jsm/controls/OrbitControls.js