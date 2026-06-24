// SkyPulse — 3D Global Flight Simulator (Three.js + WebGPU)
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ─── HTML escape helper (prevents XSS from external API data) ──
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// ─── State ──────────────────────────────────────────────
let scene, camera, renderer, controls;
let globe, atmosphere, starField;
let earthGroup = null;
let aircraftMarkers = [];
let aircraftTrails = [];
let webGPURender = null;
let flightPaths = [];
let airportLabels = [];
let searchDebounceTimer = null;
let clusterSprites = [];
let lastClusterCamDist = -1;
let countryBorderGroup = null;
let countryLabelGroup = null;
let countryLabels = [];
let countriesGeoCache = null;
let flightsCache = [];
let AIRPORTS = [];
let showLabels = true;
let lastCameraDistance = 0;
const LABEL_LOD_NEAR = 45;   // Show labels when camera <= this distance from globe surface
const LABEL_LOD_FAR = 80;    // Hide labels when camera > this distance
let showPaths = true;
let showCountries = true;
let autoRotate = false;
let clock = new THREE.Clock();
let webGPUContext = null;
let sunLight = null;
let fillLight = null;
let earthShaderUniforms = null;
let aircraftInstanced = null;
let aircraftFlightIndex = [];
const aircraftDummy = new THREE.Object3D();
const AIRCRAFT_CAP = 120;
let frameCount = 0;
let pendingRaycast = false;
let lastPointer = { x: 0, y: 0 };
let sharedAirportMarkerGeo = null;
let sharedAirportMarkerMat = null;
let sharedAirportRingGeo = null;
let sharedAirportRingMat = null;
let cloudsMesh = null; // semi-transparent cloud layer above globe
let atmosphereHalo = null; // outer atmospheric halo glow
let aircraftGlowInstanced = null; // instanced glow rings for aircraft markers

// ─── Watchlist Globe Rings ──────────────────────────────
let watchlistRings = [];
let watchlistRingsGeo = null;
let watchlistRingsMat = null;

// ─── Airline Filter State ──────────────────────────────
let activeAirlineFilter = new Set();

// ─── Manufacturer Filter State (Tier 3) ──────────────
let activeManufacturerFilter = 'all';

// ─── Heatmap State (Tier 2) ──────────────────────────
let showHeatmap = false;
let heatmapPoints = null;
let heatmapData = [];

// ─── Fleet Detail Panel State ────────────────────────
let fleetDetailPanel = null;

// ─── Flight List Search/Sort ─────────────────────────
let flightSearchQuery = '';
let flightSortKey = 'callsign'; // callsign | altitude | speed | origin_icao
let flightSortDir = 1; // 1=asc, -1=desc

// ─── Filter Bar State ────────────────────────────────
let activeStatusFilter = null; // null | 'enroute' | 'departed' | 'approaching'
let activeTypeFilter = 'all'; // 'all' | 'narrow-body' | 'wide-body' | 'regional' | 'superjumbo'

// ─── Flight Compare State ──────────────────────────────
const MAX_COMPARE = 3;
let compareFlights = []; // array of {flight, fid}
let compareMode = false; // whether to show comparison view instead of single flight detail

// ─── Globe Rotation Speed Control ──────────────────────
let globeSpeedMultiplier = 1; // 1x, 2x, 5x
const SPEED_OPTIONS = [1, 2, 5];

function addToCompare(flight) {
    const fid = flight.id ?? `${flight.latitude}-${flight.longitude}-${flight.callsign}`;
    if (compareFlights.find((c) => c.fid === fid)) return; // already selected
    if (compareFlights.length >= MAX_COMPARE) return;

    compareFlights.push({ flight, fid });
    updateCompareUI();
}

function removeFromCompare(fid) {
    compareFlights = compareFlights.filter((c) => c.fid !== fid);
    if (compareFlights.length === 0) {
        compareMode = false;
    }
    updateCompareUI();
}

function clearCompare() {
    compareFlights = [];
    compareMode = false;
    updateCompareUI();
}

function updateCompareUI() {
    const badge = document.getElementById('compare-badge');
    if (badge) {
        badge.textContent = compareFlights.length > 0 ? `${compareFlights.length}/${MAX_COMPARE}` : '';
        badge.style.display = compareFlights.length > 0 ? 'inline-block' : 'none';
    }

    // Update sidebar to show comparison view or single flight detail
    const panel = document.getElementById('airport-info');
    if (compareMode && compareFlights.length >= 2) {
        renderComparisonView(panel);
    } else if (compareFlights.length === 1) {
        showFlightInfo(compareFlights[0].flight);
    }
}

function toggleCompareMode() {
    compareMode = !compareMode;
    const btn = document.getElementById('btn-compare');
    if (btn) btn.classList.toggle('active', compareMode);

    const panel = document.getElementById('airport-info');
    if (compareMode && compareFlights.length >= 2) {
        renderComparisonView(panel);
    } else if (compareFlights.length === 1) {
        showFlightInfo(compareFlights[0].flight);
    } else {
        panel.innerHTML = '<p class="info-hint">Select flights to compare, then enable Compare mode.</p>';
    }

    document.getElementById('sidebar-right').classList.remove('collapsed');
}

function renderComparisonView(panel) {
    if (compareFlights.length < 2) return;

    let html = '<div class="airport-detail" style="display:grid;grid-template-columns:repeat(' + compareFlights.length + ',1fr);gap:16px;">';
    compareFlights.forEach((c) => {
        const f = c.flight;
        const progress = Math.round((f.progress || 0) * 100);
        html += `
            <div style="border:1px solid rgba(255,255,255,0.1);border-radius:6px;padding:12px;">
                <h4 style="margin-bottom:8px;color:#fff;">${esc(f.callsign || 'Unknown')}</h4>
                ${detailRow('Airline', f.airline ? (f.airline.name || f.airline) : '—')}
                ${detailRow('Route', f.route_label || `${esc(f.origin_icao || '?')} → ${esc(f.dest_icao || '?')}`)}
                ${detailRow('Altitude', formatAltFt(f.altitude))}
                ${detailRow('Speed', `${(f.velocity || 0).toFixed(0)} kts`)}
                ${detailRow('Heading', `${(f.heading || 0).toFixed(0)}°`)}
                ${detailRow('Aircraft', f.displayType ? f.displayType.name : '—')}
                ${f.distance_mi ? detailRow('Distance', `${f.distance_mi.toLocaleString()} mi`) : ''}
                ${f.progress != null ? `<div class="progress-block"><div class="progress-bar flight"><div class="progress-fill" style="width:${progress}%"></div></div><div class="progress-caption">${progress}%</div></div>` : ''}
                <button onclick="removeFromCompare('${esc(c.fid)}')" style="margin-top:8px;padding:4px 12px;background:#ef4444;color:white;border:none;border-radius:3px;cursor:pointer;font-size:10px;">Remove</button>
            </div>
        `;
    });

    html += '</div>';
  panel.innerHTML = html;
}

function toggleCompare(flight) {
    const fid = flight.id ?? `${flight.latitude}-${flight.longitude}-${flight.callsign}`;
    const idx = compareFlights.findIndex((c) => c.fid === fid);
    if (idx >= 0) {
        removeFromCompare(fid);
    } else {
        addToCompare(flight);
    }
}
// ─── Watchlist (pinned flights) ──────────────────────
const WATCHLIST_KEY = 'skypulse_watchlist';
let watchlist = new Set();
let watchedFlightIndex = []; // cached watched flight objects for globe rendering

function loadWatchlist() {
    try {
        const raw = localStorage.getItem(WATCHLIST_KEY);
        if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) watchlist = new Set(arr);
        }
    } catch {}
}

function saveWatchlist() {
    try {
        localStorage.setItem(WATCHLIST_KEY, JSON.stringify([...watchlist]));
    } catch {}
}

function isWatched(fid) { return watchlist.has(String(fid)); }

function toggleWatch(flight) {
    const fid = flight.id ?? `${flight.latitude}-${flight.longitude}-${flight.callsign}`;
    if (isWatched(fid)) {
        watchlist.delete(String(fid));
    } else {
        watchlist.add(String(fid));
    }
    saveWatchlist();
    updateFlightList(flightsCache, document.getElementById('data-source')?.textContent || 'live');
}

function getWatchedFlights() {
    return flightsCache.filter((f) => {
        const fid = f.id ?? `${f.latitude}-${f.longitude}-${f.callsign}`;
        return isWatched(fid);
    });
}

// ─── Heatmap Visualization (Tier 2) ──────────────────
/** Live flight density: more aircraft in a lat/lon cell → warmer color, larger glow. */
function heatmapColorFromT(t) {
    let r;
    let g;
    let b;
    if (t < 0.25) {
        const s = t / 0.25;
        r = 0;
        g = s * 0.8 + 0.1;
        b = 0.9 - s * 0.3;
    } else if (t < 0.5) {
        const s = (t - 0.25) / 0.25;
        r = s * 0.1;
        g = 0.8 + s * 0.2;
        b = 0.6 - s * 0.4;
    } else if (t < 0.75) {
        const s = (t - 0.5) / 0.25;
        r = 0.1 + s * 0.9;
        g = 1.0;
        b = 0.2 - s * 0.15;
    } else {
        const s = (t - 0.75) / 0.25;
        r = 1.0;
        g = 1.0 - s * 0.6;
        b = 0.05 + s * 0.05;
    }
    return new THREE.Color(r, g, b);
}

function disposeHeatmapLayer() {
    if (!heatmapPoints) return;
    geoLayer().remove(heatmapPoints);
    heatmapPoints.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) obj.material.dispose();
    });
    heatmapPoints = null;
}

function setHeatmapLegendVisible(on, cellCount = 0, maxDensity = 1) {
    const el = document.getElementById('heatmap-legend');
    if (!el) return;
    el.style.display = on ? 'flex' : 'none';
    const cap = document.getElementById('heatmap-legend-caption');
    if (cap && on) {
        cap.textContent = `${cellCount} cells · peak ${maxDensity} flights`;
    }
}

async function updateHeatmap() {
    if (!showHeatmap) return;

    try {
        const res = await fetch('/api/heatmap/cached');
        const data = await res.json();
        heatmapData = data.cells || [];
        const maxDensity = data.max_density || 1;

        disposeHeatmapLayer();

        if (!heatmapData.length) {
            setHeatmapLegendVisible(true, 0, maxDensity);
            return;
        }

        const group = new THREE.Group();
        group.name = 'route-heatmap';

        heatmapData.forEach((cell) => {
            const t = Math.min(1, cell.count / maxDensity);
            const color = heatmapColorFromT(t);
            const blobRadius = 0.22 + t * 0.85;
            const geo = new THREE.SphereGeometry(blobRadius, 10, 10);
            const mat = new THREE.MeshBasicMaterial({
                color,
                transparent: true,
                opacity: 0.45 + t * 0.5,
                depthWrite: false,
                blending: THREE.AdditiveBlending,
            });
            const mesh = new THREE.Mesh(geo, mat);
            const pos = latLonToVector3(cell.lat, cell.lon, 15.34);
            mesh.position.copy(pos);
            group.add(mesh);
        });

        heatmapPoints = group;
        geoLayer().add(heatmapPoints);
        setHeatmapLegendVisible(true, heatmapData.length, maxDensity);
    } catch (err) {
        console.error('Heatmap update failed:', err);
    }
}

function toggleHeatmap() {
    showHeatmap = !showHeatmap;

    if (!showHeatmap) {
        disposeHeatmapLayer();
        setHeatmapLegendVisible(false);
    } else {
        updateHeatmap();
    }

    const btn = document.getElementById('btn-heatmap');
    if (btn) {
        btn.classList.toggle('active', showHeatmap);
        btn.textContent = showHeatmap ? '🔥 Heatmap ON' : '🔥 Heatmap';
    }
}

// ─── Fleet Detail Panel ──────────────────────────────
function showFleetDetail(airlineName) {
    // Remove existing panel if any
    const existing = document.getElementById('fleet-detail-panel');
    if (existing) existing.remove();

    // Create overlay panel
    fleetDetailPanel = document.createElement('div');
    fleetDetailPanel.id = 'fleet-detail-panel';
    fleetDetailPanel.style.cssText = `
        position: fixed; top: 60px; right: 280px; width: 340px; max-height: calc(100vh - 120px);
        background: rgba(5, 12, 28, 0.95); border: 1px solid rgba(0, 212, 255, 0.3);
        border-radius: 8px; padding: 16px; z-index: 1000; overflow-y: auto;
        backdrop-filter: blur(12px); box-shadow: 0 4px 24px rgba(0,0,0,0.5);
    `;

    // Fetch airline detail from backend
    const callsignPrefix = airlineName.split(' ')[0].substring(0, 3).toUpperCase();
    fetch(`/api/airline/${callsignPrefix}`)
        .then(r => r.json())
        .then(data => {
            let html = `<h4 style="margin:0 0 12px;color:#00d4ff;font-size:15px;">${data.name || airlineName}</h4>`;

            // Fleet breakdown bar chart
            const fleet = data.fleet || {};
            if (Object.keys(fleet).length > 0) {
                html += '<div style="margin-bottom:8px;color:#8899aa;font-size:12px;">Fleet Composition</div>';
                const sorted = Object.entries(fleet).sort((a, b) => b[1] - a[1]);
                const maxCount = sorted[0]?.[1] || 1;

                sorted.forEach(([typeCode, count]) => {
                    const typeInfo = resolveAircraftType(typeCode);
                    const pct = ((count / maxCount) * 100).toFixed(0);
                    html += `
                        <div style="margin-bottom:6px;">
                            <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:2px;">
                                <span style="color:#ccc;">${typeInfo?.name || typeCode}</span>
                                <span style="color:#8899aa;">${count} aircraft</span>
                            </div>
                            <div style="height:6px;background:rgba(255,255,255,0.08);border-radius:3px;overflow:hidden;">
                                <div style="width:${pct}%;height:100%;background:linear-gradient(90deg,#00d4ff,#66ffcc);border-radius:3px;"></div>
                            </div>
                        </div>
                    `;
                });
            }

            // Top routes section (from backend)
            const topRoutes = data.top_routes || [];
            if (topRoutes.length > 0) {
                html += '<div style="margin:12px 0 8px;color:#8899aa;font-size:12px;">Top Routes</div>';
                topRoutes.slice(0, 5).forEach((route) => {
                    const routeLabel = `${route.origin_icao || '???'} → ${route.dest_icao || '???'}`;
                    html += `
                        <div style="display:flex;justify-content:space-between;font-size:11px;padding:3px 0;border-bottom:1px solid rgba(255,255,255,0.04);">
                            <span style="color:#ccc;">${routeLabel}</span>
                            <span style="color:#667;">${route.count || 0} flights</span>
                        </div>
                    `;
                });
            }

            // Stats row
            html += `
                <div style="display:flex;gap:12px;margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08);">
                    <div style="flex:1;text-align:center;">
                        <div style="font-size:18px;color:#fff;font-weight:bold;">${data.active_flights || 0}</div>
                        <div style="font-size:10px;color:#667;">Active</div>
                    </div>
                    <div style="flex:1;text-align:center;">
                        <div style="font-size:18px;color:#fff;font-weight:bold;">${Object.keys(fleet).length}</div>
                        <div style="font-size:10px;color:#667;">Types</div>
                    </div>
                    <div style="flex:1;text-align:center;">
                        <div style="font-size:18px;color:#fff;font-weight:bold;">${data.iata || ''}</div>
                        <div style="font-size:10px;color:#667;">IATA</div>
                    </div>
                </div>
            `;

            fleetDetailPanel.innerHTML = html;
        })
        .catch(err => {
            console.error('Fleet detail fetch failed:', err);
            fleetDetailPanel.innerHTML = `<p style="color:#ff6666;">Failed to load fleet data</p>`;
        });

    // Close button
    const closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = `position:absolute;top:8px;right:12px;background:none;border:none;color:#667;font-size:16px;cursor:pointer;padding:4px 8px;`;
    closeBtn.addEventListener('click', () => {
        if (fleetDetailPanel) fleetDetailPanel.remove();
        fleetDetailPanel = null;
    });
    fleetDetailPanel.appendChild(closeBtn);

    document.body.appendChild(fleetDetailPanel);
}

// ─── Aircraft Type Classification (Tier 3) ──────────────
const TYPE_DB = {
    // Airbus A220 (narrow-body)
    'BCS1': {name:'Airbus A220-100', cat:'narrow-body', mfr:'airbus'}, 'BCS3': {name:'Airbus A220-300', cat:'narrow-body', mfr:'airbus'},
    // Airbus A300 (wide-body)
    'A304': {name:'Airbus A300B4', cat:'wide-body', mfr:'airbus'}, 'A306': {name:'Airbus A300-600', cat:'wide-body', mfr:'airbus'},
    // Airbus A310 (wide-body)
    'A310': {name:'Airbus A310', cat:'wide-body', mfr:'airbus'},
    // Airbus A318 (narrow-body)
    'A318': {name:'Airbus A318', cat:'narrow-body', mfr:'airbus'},
    // Airbus A319 family (narrow-body)
    'A319': {name:'Airbus A319', cat:'narrow-body', mfr:'airbus'}, 'A319CJ': {name:'Airbus A319CJ', cat:'narrow-body', mfr:'airbus'},
    // Airbus A320 family (narrow-body)
    'A320': {name:'Airbus A320', cat:'narrow-body', mfr:'airbus'}, 'A320neo': {name:'Airbus A320neo', cat:'narrow-body', mfr:'airbus'},
    // Airbus A321 family (narrow-body)
    'A321': {name:'Airbus A321', cat:'narrow-body', mfr:'airbus'}, 'A321neo': {name:'Airbus A321neo', cat:'narrow-body', mfr:'airbus'}, 'A321XLR': {name:'Airbus A321XLR', cat:'narrow-body', mfr:'airbus'},
    // Airbus A330 family (wide-body)
    'A332': {name:'Airbus A330-200', cat:'wide-body', mfr:'airbus'}, 'A333': {name:'Airbus A330-300', cat:'wide-body', mfr:'airbus'}, 'A338': {name:'Airbus A330-800neo', cat:'wide-body', mfr:'airbus'}, 'A339': {name:'Airbus A330-900neo', cat:'wide-body', mfr:'airbus'},
    // Airbus A340 family (wide-body)
    'A342': {name:'Airbus A340-200', cat:'wide-body', mfr:'airbus'}, 'A343': {name:'Airbus A340-300', cat:'wide-body', mfr:'airbus'}, 'A345': {name:'Airbus A340-500', cat:'wide-body', mfr:'airbus'}, 'A346': {name:'Airbus A340-600', cat:'wide-body', mfr:'airbus'},
    // Airbus A350 family (wide-body)
    'A359': {name:'Airbus A350-900', cat:'wide-body', mfr:'airbus'}, 'A35K': {name:'Airbus A350-1000', cat:'wide-body', mfr:'airbus'},
    // Airbus A380 (superjumbo)
    'A388': {name:'Airbus A380-800', cat:'superjumbo', mfr:'airbus'},
    // Boeing 717 (narrow-body)
    'B712': {name:'Boeing 717-200', cat:'narrow-body', mfr:'boeing'},
    // Boeing 737 Classic (narrow-body)
    'B733': {name:'Boeing 737-300', cat:'narrow-body', mfr:'boeing'}, 'B734': {name:'Boeing 737-400', cat:'narrow-body', mfr:'boeing'}, 'B735': {name:'Boeing 737-500', cat:'narrow-body', mfr:'boeing'},
    // Boeing 737 Next Gen (narrow-body)
    'B736': {name:'Boeing 737-600', cat:'narrow-body', mfr:'boeing'}, 'B737': {name:'Boeing 737-700', cat:'narrow-body', mfr:'boeing'}, 'B738': {name:'Boeing 737-800', cat:'narrow-body', mfr:'boeing'}, 'B739': {name:'Boeing 737-900', cat:'narrow-body', mfr:'boeing'},
    // Boeing 737 MAX (narrow-body)
    'B37M': {name:'Boeing 737 MAX 8', cat:'narrow-body', mfr:'boeing'}, 'B38M': {name:'Boeing 737 MAX 9', cat:'narrow-body', mfr:'boeing'}, 'B39M': {name:'Boeing 737 MAX 10', cat:'narrow-body', mfr:'boeing'},
    // Boeing 747 family (wide-body)
    'B744': {name:'Boeing 747-400', cat:'wide-body', mfr:'boeing'}, 'B748': {name:'Boeing 747-8', cat:'wide-body', mfr:'boeing'}, 'B74F': {name:'Boeing 747 Freighter', cat:'freighter', mfr:'boeing'},
    // Boeing 757 (narrow-body)
    'B752': {name:'Boeing 757-200', cat:'narrow-body', mfr:'boeing'}, 'B753': {name:'Boeing 757-300', cat:'narrow-body', mfr:'boeing'},
    // Boeing 767 (wide-body)
    'B762': {name:'Boeing 767-300', cat:'wide-body', mfr:'boeing'}, 'B763': {name:'Boeing 767-300ER', cat:'wide-body', mfr:'boeing'}, 'B764': {name:'Boeing 767-400ER', cat:'wide-body', mfr:'boeing'},
    // Boeing 777 family (wide-body)
    'B772': {name:'Boeing 777-200', cat:'wide-body', mfr:'boeing'}, 'B773': {name:'Boeing 777-300', cat:'wide-body', mfr:'boeing'}, 'B779': {name:'Boeing 777-8', cat:'wide-body', mfr:'boeing'},
    'B77L': {name:'Boeing 777-200LR', cat:'wide-body', mfr:'boeing'}, 'B77W': {name:'Boeing 777-300ER', cat:'wide-body', mfr:'boeing'},
    // Boeing 787 family (wide-body)
    'B788': {name:'Boeing 787-8 Dreamliner', cat:'wide-body', mfr:'boeing'}, 'B789': {name:'Boeing 787-9 Dreamliner', cat:'wide-body', mfr:'boeing'}, 'B78X': {name:'Boeing 787-10 Dreamliner', cat:'wide-body', mfr:'boeing'},
    // Boeing 747/767 freighters
    'B74F': {name:'Boeing 747 Freighter', cat:'freighter', mfr:'boeing'}, 'B763': {name:'Boeing 767-300ERF', cat:'freighter', mfr:'boeing'},
    // Embraer ERJ family (regional)
    'E120': {name:'Embraer ERJ-120', cat:'regional', mfr:'embraer'}, 'E135': {name:'Embraer ERJ-135', cat:'regional', mfr:'embraer'}, 'E145': {name:'Embraer ERJ-145', cat:'regional', mfr:'embraer'},
    // Embraer E-Jets (regional)
    'E170': {name:'Embraer E170', cat:'regional', mfr:'embraer'}, 'E175': {name:'Embraer E175', cat:'regional', mfr:'embraer'},
    'E190': {name:'Embraer E190', cat:'regional', mfr:'embraer'}, 'E195': {name:'Embraer E195', cat:'regional', mfr:'embraer'},
    // Embraer E2 family (regional)
    'E290': {name:'Embraer E195-E2', cat:'regional', mfr:'embraer'}, 'E17E': {name:'Embraer E175-E2', cat:'regional', mfr:'embraer'},
    // ATR turboprops (regional)
    'AT30': {name:'ATR 42-300', cat:'regional', mfr:'airbus'}, 'AT45': {name:'ATR 42-500', cat:'regional', mfr:'airbus'}, 'AT76': {name:'ATR 72-600', cat:'regional', mfr:'airbus'},
    // Bombardier CRJ family (regional)
    'CRJ2': {name:'Bombardier CRJ-200', cat:'regional', mfr:'bombardier'}, 'CRJ7': {name:'Bombardier CRJ-700', cat:'regional', mfr:'bombardier'}, 'CRJ9': {name:'Bombardier CRJ-900', cat:'regional', mfr:'bombardier'}, 'CRJX': {name:'Bombardier CRJ-1000', cat:'regional', mfr:'bombardier'},
    // Bombardier Dash 8 (turboprop)
    'DH8A': {name:'Dash 8-100', cat:'turboprop', mfr:'dehavilland'}, 'DH8B': {name:'Dash 8-200', cat:'turboprop', mfr:'dehavilland'}, 'DH8C': {name:'Dash 8-300', cat:'turboprop', mfr:'dehavilland'}, 'DH8D': {name:'Dash 8-400', cat:'turboprop', mfr:'dehavilland'},
    // Sukhoi Superjet (narrow-body)
    'SU95': {name:'Sukhoi Superjet-100', cat:'narrow-body', mfr:'sukhoi'},
    // COMAC (narrow-body)
    'C919': {name:'COMAC C919', cat:'narrow-body', mfr:'comac'},
    // Ilyushin (wide-body)
    'IL96': {name:'Ilyushin Il-96', cat:'wide-body', mfr:'ilyushin'},
    // Tupolev (narrow-body)
    'TU134': {name:'Tupolev Tu-134', cat:'narrow-body', mfr:'tupolev'}, 'TU154': {name:'Tupolev Tu-154', cat:'narrow-body', mfr:'tupolev'},
    // McDonnell Douglas (legacy)
    'MD80': {name:'McDonnell Douglas MD-80', cat:'narrow-body', mfr:'mcdonnell-douglas'}, 'MD83': {name:'McDonnell Douglas MD-83', cat:'narrow-body', mfr:'mcdonnell-douglas'}, 'MD88': {name:'McDonnell Douglas MD-88', cat:'narrow-body', mfr:'mcdonnell-douglas'},
    'MD11': {name:'McDonnell Douglas MD-11', cat:'wide-body', mfr:'mcdonnell-douglas'}, 'MDC9': {name:'McDonnell Douglas DC-9', cat:'narrow-body', mfr:'mcdonnell-douglas'},
    // Fokker (regional)
    'F70': {name:'Fokker 70', cat:'regional', mfr:'fokker'}, 'F100': {name:'Fokker 100', cat:'regional', mfr:'fokker'},
    // Gulfstream (business jet)
    'G150': {name:'Gulfstream G150', cat:'business-jet', mfr:'gulfstream'}, 'G200': {name:'Gulfstream G200', cat:'business-jet', mfr:'gulfstream'},
    'G300': {name:'Gulfstream G300S', cat:'business-jet', mfr:'gulfstream'}, 'G400': {name:'Gulfstream G400', cat:'business-jet', mfr:'gulfstream'},
    'G450': {name:'Gulfstream G450', cat:'business-jet', mfr:'gulfstream'}, 'G500': {name:'Gulfstream G500', cat:'business-jet', mfr:'gulfstream'},
    'G550': {name:'Gulfstream G550', cat:'business-jet', mfr:'gulfstream'}, 'G600': {name:'Gulfstream G600', cat:'business-jet', mfr:'gulfstream'},
    // Dassault Falcon (business jet)
    'F900': {name:'Dassault Falcon 900', cat:'business-jet', mfr:'dassault'}, 'F2000': {name:'Dassault Falcon 2000', cat:'business-jet', mfr:'dassault'},
    'F7X': {name:'Dassault Falcon 7X', cat:'business-jet', mfr:'dassault'}, 'F8X': {name:'Dassault Falcon 8X', cat:'business-jet', mfr:'dassault'},
    // Cessna (business jet)
    'C500': {name:'Cessna Citation CJ2+', cat:'business-jet', mfr:'cessna'}, 'C510': {name:'Cessna Citation Mustang', cat:'business-jet', mfr:'cessna'},
    'C525': {name:'Cessna Citation Bravo', cat:'business-jet', mfr:'cessna'}, 'C560': {name:'Cessna Citation V', cat:'business-jet', mfr:'cessna'},
    'C68A': {name:'Cessna Citation Sovereign', cat:'business-jet', mfr:'cessna'}, 'C700': {name:'Cessna Citation CJ3+', cat:'business-jet', mfr:'cessna'},
    // Learjet (business jet)
    'LJ35': {name:'Learjet 35', cat:'business-jet', mfr:'gulfstream'}, 'LJ45': {name:'Learjet 45', cat:'business-jet', mfr:'gulfstream'}, 'LJ60': {name:'Learjet 60', cat:'business-jet', mfr:'gulfstream'},
    // Pilatus (turboprop/business)
    'PC12': {name:'Pilatus PC-12', cat:'turboprop', mfr:'pilatus'}, 'PC24': {name:'Pilatus PC-24', cat:'business-jet', mfr:'pilatus'},
    // Beechcraft (turboprop)
    'BE9L': {name:'Beechcraft King Air 90', cat:'turboprop', mfr:'beechcraft'}, 'BE1H': {name:'Beechcraft King Air 350', cat:'turboprop', mfr:'beechcraft'},
    // Antonov (cargo)
    'AN124': {name:'Antonov An-124', cat:'freighter', mfr:'antonov'}, 'AN225': {name:'Antonov An-225', cat:'freighter', mfr:'antonov'},
    // Lockheed (wide-body/freighter)
    'L101': {name:'Lockheed L-1011 TriStar', cat:'wide-body', mfr:'lockheed'}, 'LC40': {name:'Lockheed C-130 Hercules', cat:'military', mfr:'lockheed'},
};

// ─── Manufacturer filter options (Tier 3) ──────────────
const MANUFACTURERS = [
    {id: 'all', label: 'All Manufacturers'},
    {id: 'airbus', label: 'Airbus'},
    {id: 'boeing', label: 'Boeing'},
    {id: 'embraer', label: 'Embraer'},
    {id: 'bombardier', label: 'Bombardier (CRJ)'},
    {id: 'dehavilland', label: 'De Havilland (Dash 8)'},
    {id: 'cessna', label: 'Cessna'},
    {id: 'gulfstream', label: 'Gulfstream/Learjet'},
    {id: 'dassault', label: 'Dassault Falcon'},
    {id: 'pilatus', label: 'Pilatus'},
    {id: 'beechcraft', label: 'Beechcraft'},
    {id: 'sukhoi', label: 'Sukhoi'},
    {id: 'comac', label: 'COMAC'},
];

function resolveAircraftType(typeCode) {
    if (!typeCode) return null;
    const code = typeCode.trim().toUpperCase();
    // Direct lookup
    if (TYPE_DB[code]) return TYPE_DB[code];
    // Partial match: try stripping trailing digits/letters
    const base = code.replace(/[\d]+$/, '');
    for (const key of Object.keys(TYPE_DB)) {
        if (key.startsWith(base) || base.startsWith(key.slice(0, 3))) {
            return TYPE_DB[key];
        }
    }
    // Fallback: raw type code as name
    return {name: typeCode.trim(), cat:'unknown', mfr:'unknown'};
}

// Get unique manufacturers from TYPE_DB (for dynamic filter)
function getManufacturers() {
    const set = new Set();
    for (const entry of Object.values(TYPE_DB)) {
        if (entry.mfr && entry.mfr !== 'unknown') set.add(entry.mfr);
    }
    return [...set].sort();
}

// Airports loaded from /api/airports

async function loadAirports() {
    const res = await fetch('/api/airports');
    const data = await res.json();
    AIRPORTS = data.airports || [];
    const el = document.getElementById('airport-count');
    if (el) el.textContent = String(AIRPORTS.length);
}

// ─── Init ───────────────────────────────────────────────
async function init() {
    updateLoadingProgress(10);

    // Scene setup
    scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0x000815, 0.0008);

    const ambient = new THREE.AmbientLight(0x4a5a6e, 0.58);
    scene.add(ambient);
    const hemi = new THREE.HemisphereLight(0x8ec4ff, 0x3d4a5c, 0.48);
    scene.add(hemi);
    sunLight = new THREE.DirectionalLight(0xfff8f0, 0.82);
    sunLight.position.set(80, 40, 60);
    scene.add(sunLight);
    fillLight = new THREE.DirectionalLight(0x9ab0c8, 0.38);
    fillLight.position.set(-75, 15, -55);
    scene.add(fillLight);

    // Camera
    camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 1000);
    camera.position.set(0, 30, 60);

    // Renderer (WebGL2 for Three.js)
    renderer = new THREE.WebGLRenderer({
        antialias: false,
        alpha: true,
        powerPreference: 'high-performance',
    });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    document.getElementById('canvas-container').appendChild(renderer.domElement);

    updateLoadingProgress(30);

    // Direct WebGL render (no bloom pass)

    // Controls
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.05;
    controls.autoRotate = false;
    controls.autoRotateSpeed = 0.3;
    controls.minDistance = 20;
    controls.maxDistance = 150;
    controls.enablePan = false;

    updateLoadingProgress(40);

    // Build scene elements
    createStarField();
    await loadAirports();
    await createGlobe();
    createAtmosphere();
    createAirportMarkers();

    updateLoadingProgress(70);

    // Try WebGPU for post-processing overlay
    tryInitWebGPU();

    updateLoadingProgress(90);

    // Load live data (do not block first paint on slow network)
    loadFlights(true).catch((err) => console.error('Failed to load flights:', err));

    updateLoadingProgress(100);

    // Hide loading screen once scene is ready (sync + short delay for CSS fade)
    const loadingEl = document.getElementById('loading-screen');
    if (loadingEl) loadingEl.classList.add('hidden');
    setTimeout(() => {
        if (loadingEl) {
            loadingEl.classList.add('hidden');
            loadingEl.style.display = 'none';
        }
    }, 600);

    // Setup UI events
    setupUIEvents();

    // Start render loop
    animate();

    // Auto-refresh flights every 5 minutes (reduced from 10)
    let refreshTimer = setInterval(() => { if (!document.hidden) loadFlights(true); }, 300000);

    // Pause auto-refresh when tab is hidden to save bandwidth
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            clearInterval(refreshTimer);
        } else {
            refreshTimer = setInterval(() => loadFlights(true), 300000);
            // Force immediate refresh on tab return
            loadFlights(true);
        }
    });
}

// ─── Star Field ─────────────────────────────────────────
function createStarField() {
    const starsGeometry = new THREE.BufferGeometry();
    const starCount = 1200;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);

    for (let i = 0; i < starCount; i++) {
        const i3 = i * 3;
        const radius = 200 + Math.random() * 300;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);

        positions[i3]     = radius * Math.sin(phi) * Math.cos(theta);
        positions[i3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
        positions[i3 + 2] = radius * Math.cos(phi);

        // Slight color variation (blue-white to warm white)
        const warmth = Math.random();
        colors[i3]     = 0.8 + warmth * 0.2;
        colors[i3 + 1] = 0.85 + warmth * 0.1;
        colors[i3 + 2] = 0.9 + (1 - warmth) * 0.1;
    }

    starsGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starsGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const starsMaterial = new THREE.PointsMaterial({
        size: 0.5,
        vertexColors: true,
        transparent: true,
        opacity: 0.8,
        sizeAttenuation: true,
    });

    starField = new THREE.Points(starsGeometry, starsMaterial);
    scene.add(starField);
}

// ─── Globe ──────────────────────────────────────────────
async function createGlobe() {
    const globeGroup = new THREE.Group();
    earthGroup = globeGroup;
    const earthGeometry = new THREE.SphereGeometry(15, 64, 64);
    const loader = new THREE.TextureLoader();

    const [colorMap] = await Promise.all([
        loader.loadAsync('/static/img/earth-blue-marble.jpg'),
    ]);
    colorMap.colorSpace = THREE.SRGBColorSpace;

    const earthMaterial = new THREE.MeshLambertMaterial({
        map: colorMap,
        emissive: new THREE.Color(0x0c1420),
        emissiveIntensity: 0.14,
    });

    earthMaterial.customProgramCacheKey = () => 'skypulse-earth-daynight-v3';
    earthMaterial.onBeforeCompile = (shader) => {
        shader.uniforms.uSunDir = { value: new THREE.Vector3(1, 0.5, 0.4).normalize() };
        shader.uniforms.uNightFloor = { value: 0.62 };
        earthShaderUniforms = shader.uniforms;

        shader.vertexShader = shader.vertexShader.replace(
            '#include <common>',
            `#include <common>
            varying vec3 vWorldNormal;`,
        );
        shader.vertexShader = shader.vertexShader.replace(
            '#include <beginnormal_vertex>',
            `#include <beginnormal_vertex>
            vWorldNormal = normalize((modelMatrix * vec4(objectNormal, 0.0)).xyz);`,
        );

        shader.fragmentShader = shader.fragmentShader.replace(
            '#include <common>',
            `#include <common>
            uniform vec3 uSunDir;
            uniform float uNightFloor;
            varying vec3 vWorldNormal;`,
        );
        shader.fragmentShader = shader.fragmentShader.replace(
            '#include <opaque_fragment>',
            `
            float sunDot = dot(normalize(vWorldNormal), normalize(uSunDir));
            float dayMix = smoothstep(-0.1, 0.32, sunDot);

            // City lights: warm glow on night side
            vec3 cityLights = vec3(0.0);
            if (sunDot < 0.0) {
                float lightIntensity = pow(max(0.0, -sunDot), 1.5) * 0.6;
                // Procedural city lights via noise-like pattern
                vec3 p = vWorldNormal * 20.0;
                float cityNoise = fract(sin(dot(p.xz, vec2(12.9898, 78.233))) * 43758.5453);
                float cityMask = step(0.65, cityNoise) * step(0.3, p.y); // avoid poles
                cityLights = vec3(1.0, 0.85, 0.5) * lightIntensity * cityMask * 0.4;
            }

            vec3 nightRgb = gl_FragColor.rgb * uNightFloor + vec3(0.04, 0.05, 0.07);
            gl_FragColor.rgb = mix(nightRgb + cityLights, gl_FragColor.rgb, dayMix);
            #include <opaque_fragment>
            `,
        );
    };

    globe = new THREE.Mesh(earthGeometry, earthMaterial);
    globe.userData = { type: 'globe' };
    globeGroup.add(globe);

    // ─── Cloud Layer (semi-transparent rotating sphere) ──
    const cloudGeo = new THREE.SphereGeometry(15.25, 64, 64);
    const cloudCanvas = document.createElement('canvas');
    cloudCanvas.width = 512;
    cloudCanvas.height = 256;
    const cCtx = cloudCanvas.getContext('2d');
    // Procedural cloud noise via overlapping circles
    for (let i = 0; i < 300; i++) {
        const cx = Math.random() * 512;
        const cy = Math.random() * 256;
        const r = 8 + Math.random() * 40;
        const grad = cCtx.createRadialGradient(cx, cy, 0, cx, cy, r);
        const alpha = 0.03 + Math.random() * 0.12;
        grad.addColorStop(0, `rgba(255,255,255,${alpha})`);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        cCtx.fillStyle = grad;
        cCtx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
    const cloudTex = new THREE.CanvasTexture(cloudCanvas);
    cloudTex.wrapS = THREE.RepeatWrapping;
    const cloudMat = new THREE.MeshBasicMaterial({
        map: cloudTex,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        blending: THREE.NormalBlending,
    });
    cloudsMesh = new THREE.Mesh(cloudGeo, cloudMat);
    cloudsMesh.renderOrder = 2; // above earth (1), below paths (3)
    globeGroup.add(cloudsMesh);

    scene.add(globeGroup);
    // Country borders are large (~47MB GeoJSON) — build after first paint so init does not hang
    void createCountryBorders(globeGroup).catch((err) => console.warn('Country borders:', err));
}

async function createCountryBorders(globeGroup) {
    const res = await fetch('/api/geo/countries');
    const geo = await res.json();
    countriesGeoCache = geo;
    countryBorderGroup = new THREE.Group();
    countryBorderGroup.name = 'country-borders';

    const BORDER_RADIUS = 15.18;

    const lineMat = new THREE.LineBasicMaterial({
        color: 0xffdd88,
        transparent: true,
        opacity: 0.58,
        depthTest: true,
        depthWrite: false,
    });

    const positions = [];

    const pushSegment = (a, b) => {
        if (!a || !b) return;
        if (Math.abs(a.lon - b.lon) > 95) return;
        positions.push(
            a.v.x, a.v.y, a.v.z,
            b.v.x, b.v.y, b.v.z,
        );
    };

    const addRing = (ring) => {
        if (!ring || ring.length < 3) return;
        const step = ring.length > 100 ? Math.ceil(ring.length / 40) : 1;
        const nodes = [];
        for (let i = 0; i < ring.length; i += step) {
            const lon = ring[i][0];
            const lat = ring[i][1];
            nodes.push({
                lon,
                lat,
                v: latLonToVector3(lat, lon, BORDER_RADIUS),
            });
        }
        if (nodes.length < 2) return;
        for (let i = 0; i < nodes.length - 1; i++) {
            pushSegment(nodes[i], nodes[i + 1]);
        }
        pushSegment(nodes[nodes.length - 1], nodes[0]);
    };

    for (const feat of geo.features || []) {
        const geom = feat.geometry;
        if (!geom) continue;
        if (geom.type === 'Polygon') {
            addRing(geom.coordinates[0]);
        } else if (geom.type === 'MultiPolygon') {
            for (const poly of geom.coordinates) {
                addRing(poly[0]);
            }
        }
    }

    if (!positions.length) {
        console.warn('Country borders: no line segments (check /api/geo/countries)');
        return;
    }

    const borderGeo = new THREE.BufferGeometry();
    borderGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const borders = new THREE.LineSegments(borderGeo, lineMat);
    borders.frustumCulled = false;
    borders.renderOrder = 4;
    countryBorderGroup.add(borders);
    countryBorderGroup.visible = showCountries;
    globeGroup.add(countryBorderGroup);
    buildCountryLabels(geo, globeGroup);
}

function largestExteriorRing(geom) {
    if (!geom) return null;
    if (geom.type === 'Polygon') return geom.coordinates[0];
    if (geom.type === 'MultiPolygon') {
        let best = null;
        let bestLen = 0;
        for (const poly of geom.coordinates) {
            const ring = poly?.[0];
            if (ring && ring.length > bestLen) {
                bestLen = ring.length;
                best = ring;
            }
        }
        return best;
    }
    return null;
}

function ringCentroidLonLat(ring) {
    if (!ring || ring.length < 3) return null;
    const n = ring.length - 1;
    if (n < 1) return null;
    let slon = 0;
    let slat = 0;
    for (let i = 0; i < n; i++) {
        slon += ring[i][0];
        slat += ring[i][1];
    }
    return { lon: slon / n, lat: slat / n };
}

function buildCountryLabels(geo, globeGroup) {
    if (countryLabelGroup) {
        globeGroup.remove(countryLabelGroup);
        countryLabelGroup.traverse((obj) => {
            if (obj.material?.map) obj.material.map.dispose();
            if (obj.material) obj.material.dispose();
        });
        countryLabelGroup = null;
    }
    countryLabels = [];
    countryLabelGroup = new THREE.Group();
    countryLabelGroup.name = 'country-labels';

    const seen = new Set();
    const LABEL_R = 15.22;

    for (const feat of geo.features || []) {
        const name = feat.properties?.name || feat.properties?.ADMIN;
        if (!name || seen.has(name)) continue;
        const ring = largestExteriorRing(feat.geometry);
        const c = ringCentroidLonLat(ring);
        if (!c) continue;
        if (Math.abs(c.lat) > 82) continue;

        seen.add(name);
        const displayName = name.length > 16 ? `${name.slice(0, 15)}…` : name;
        const label = createTextSprite(displayName, '#e8d5a3', {
            fontSize: 10,
            fontWeight: '600',
            canvasWidth: 128,
            canvasHeight: 22,
            scale: [2.0, 0.5, 1],
        });
        const pos = latLonToVector3(c.lat, c.lon, LABEL_R);
        label.position.copy(pos).multiplyScalar(1.015);
        label.visible = showCountries;
        label.userData = { type: 'country-label', name, baseScale: [2.0, 0.5, 1] };
        countryLabelGroup.add(label);
        countryLabels.push(label);
    }

    countryLabelGroup.visible = showCountries;
    globeGroup.add(countryLabelGroup);
}

// ─── Airport Markers ────────────────────────────────────
const COUNTRY_CODE_MAP = {
    'United States': 'US', 'United Kingdom': 'GB', 'Germany': 'DE', 'France': 'FR',
    'Japan': 'JP', 'China': 'CN', 'Australia': 'AU', 'Canada': 'CA',
    'Netherlands': 'NL', 'India': 'IN', 'Singapore': 'SG', 'South Korea': 'KR',
    'Brazil': 'BR', 'Mexico': 'MX', 'Spain': 'ES', 'Italy': 'IT',
    'Hong Kong': 'HK', 'UAE': 'AE',
};

function countryCodeForAirport(airport) {
    return COUNTRY_CODE_MAP[airport.country] || '';
}

// ─── Atmosphere Glow (multi-layered) ──────────────────────
function createAtmosphere() {
    // Inner atmospheric glow (blue rim)
    const atmosphereGeometry = new THREE.SphereGeometry(15.8, 32, 32);
    const atmosphereMaterial = new THREE.ShaderMaterial({
        vertexShader: `
            varying vec3 vNormal;
            void main() {
                vNormal = normalize(normalMatrix * normal);
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: `
            varying vec3 vNormal;
            void main() {
                float intensity = pow(0.65 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 2.0);
                gl_FragColor = vec4(0.0, 0.8, 1.0, 1.0) * intensity;
            }
        `,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
        transparent: true,
    });

    atmosphere = new THREE.Mesh(atmosphereGeometry, atmosphereMaterial);
    scene.add(atmosphere);

    // Outer halo (soft white-blue glow)
    const haloGeometry = new THREE.SphereGeometry(16.5, 32, 32);
    const haloMaterial = new THREE.ShaderMaterial({
        vertexShader: `
            varying vec3 vNormal;
            void main() {
                vNormal = normalize(normalMatrix * normal);
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: `
            varying vec3 vNormal;
            void main() {
                float intensity = pow(0.5 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 3.0);
                gl_FragColor = vec4(0.3, 0.6, 1.0, 0.4) * intensity;
            }
        `,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
        transparent: true,
    });

    atmosphereHalo = new THREE.Mesh(haloGeometry, haloMaterial);
    scene.add(atmosphereHalo);
}

// ─── Airport Markers ────────────────────────────────────
function vector3ToLatLon(v) {
    const n = v.clone().normalize();
    const lat = 90 - (Math.acos(n.y) * 180) / Math.PI;
    const lon = (Math.atan2(n.z, -n.x) * 180) / Math.PI - 180;
    return { lat, lon };
}

/** World-space hit → lat/lon in globe-fixed frame (earthGroup rotates). */
function latLonFromGlobeHit(worldPoint) {
    if (earthGroup) {
        return vector3ToLatLon(earthGroup.worldToLocal(worldPoint.clone()));
    }
    return vector3ToLatLon(worldPoint);
}

function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0];
        const yi = ring[i][1];
        const xj = ring[j][0];
        const yj = ring[j][1];
        const intersect = ((yi > lat) !== (yj > lat))
            && (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi);
        if (intersect) inside = !inside;
    }
    return inside;
}

function countryAtLatLon(lat, lon, geo) {
    if (!geo?.features) return null;
    for (const feat of geo.features) {
        const name = feat.properties?.name || feat.properties?.ADMIN;
        const geom = feat.geometry;
        if (!name || !geom) continue;

        const testPoly = (coordinates) => {
            if (!coordinates?.[0]) return false;
            if (!pointInRing(lon, lat, coordinates[0])) return false;
            for (let h = 1; h < coordinates.length; h++) {
                if (pointInRing(lon, lat, coordinates[h])) return false;
            }
            return true;
        };

        if (geom.type === 'Polygon' && testPoly(geom.coordinates)) return name;
        if (geom.type === 'MultiPolygon') {
            for (const poly of geom.coordinates) {
                if (testPoly(poly)) return name;
            }
        }
    }
    return null;
}

async function resolveCountryAt(lat, lon) {
    if (countriesGeoCache) {
        const local = countryAtLatLon(lat, lon, countriesGeoCache);
        if (local) return local;
    }
    try {
        const res = await fetch(`/api/country?lat=${lat}&lon=${lon}`);
        if (!res.ok) return null;
        const info = await res.json();
        return info.country || null;
    } catch {
        return null;
    }
}

function formatAltFt(altitude) {
    if (!altitude) return '—';
    const ft = altitude > 20000 ? altitude : altitude * 3.28084;
    return `${(ft / 1000).toFixed(1)}k ft`;
}

function latLonToVector3(lat, lon, radius) {
    const phi = (90 - lat) * Math.PI / 180;
    const theta = (lon + 180) * Math.PI / 180;
    return new THREE.Vector3(
        -radius * Math.sin(phi) * Math.cos(theta),
        radius * Math.cos(phi),
        radius * Math.sin(phi) * Math.sin(theta)
    );
}

function geoLayer() {
    return earthGroup || scene;
}

function createAirportMarkers() {
    if (!sharedAirportMarkerGeo) {
        sharedAirportMarkerGeo = new THREE.SphereGeometry(0.07, 8, 8);
        sharedAirportMarkerMat = new THREE.MeshBasicMaterial({ color: 0x00d4ff });
        sharedAirportRingGeo = new THREE.RingGeometry(0.09, 0.14, 12);
        sharedAirportRingMat = new THREE.MeshBasicMaterial({
            color: 0x00d4ff,
            transparent: true,
            opacity: 0.35,
            side: THREE.DoubleSide,
        });
    }

    AIRPORTS.forEach((airport) => {
        const pos = latLonToVector3(airport.lat, airport.lon, 15.1);

        // Hub classification: major hubs get larger markers + glow rings
        const isMajorHub = ['KJFK', 'KLAX', 'EGLL', 'KDEN', 'KORD', 'LFPG', 'EDDF',
            'RJTT', 'ZBAA', 'VHHH', 'OMDB', 'SBGR', 'YSSY', 'CYYZ'].includes(airport.icao);
        const isRegional = airport.country && ['US', 'GB', 'DE', 'FR', 'JP', 'CN', 'AU', 'CA']
            .includes(countryCodeForAirport(airport));

        const markerScale = isMajorHub ? 2.5 : (isRegional ? 1.8 : 1);
        const markerColor = isMajorHub ? 0xffaa44 : (isRegional ? 0x66ffcc : 0x00d4ff);

        // Hub glow ring (outer)
        if (isMajorHub) {
            const glowGeo = new THREE.RingGeometry(0.18, 0.25, 24);
            const glowMat = new THREE.MeshBasicMaterial({
                color: markerColor, transparent: true, opacity: 0.2, side: THREE.DoubleSide,
            });
            const glowRing = new THREE.Mesh(glowGeo, glowMat);
            glowRing.position.copy(pos);
            glowRing.lookAt(new THREE.Vector3(0, 0, 0));
            geoLayer().add(glowRing);
            airport._glowRing = glowRing;
        }

        const marker = new THREE.Mesh(sharedAirportMarkerGeo.clone(),
            new THREE.MeshBasicMaterial({ color: markerColor }));
        marker.scale.setScalar(markerScale);
        marker.position.copy(pos);
        marker.userData = { type: 'airport', data: airport };
        geoLayer().add(marker);

        const ring = new THREE.Mesh(sharedAirportRingGeo.clone(),
            new THREE.MeshBasicMaterial({ color: markerColor, transparent: true, opacity: 0.35, side: THREE.DoubleSide }));
        ring.scale.setScalar(markerScale * 1.2);
        ring.position.copy(pos);
        ring.lookAt(new THREE.Vector3(0, 0, 0));
        geoLayer().add(ring);

        const labelText = airport.city
            ? `${airport.icao}\n${airport.city}`
            : airport.icao;
        const label = createTextSprite(labelText, isMajorHub ? '#ffaa44' : '#00d4ff', {
            fontSize: 17,
            subFontSize: 13,
            multiLine: Boolean(airport.city),
            canvasWidth: 160,
            canvasHeight: airport.city ? 44 : 32,
            scale: airport.city ? [3.4, 1.05, 1] : [3, 0.75, 1],
        });
        label.position.copy(pos).multiplyScalar(1.08);
        label.visible = showLabels;
        label.userData = { type: 'label', data: airport };
        geoLayer().add(label);
        airportLabels.push(label);

        // Add pulsing animation ring for major hubs
        if (isMajorHub) {
            const pulseGeo = new THREE.RingGeometry(0.12, 0.16, 24);
            const pulseMat = new THREE.MeshBasicMaterial({
                color: markerColor, transparent: true, opacity: 0.15, side: THREE.DoubleSide,
            });
            const pulseRing = new THREE.Mesh(pulseGeo, pulseMat);
            pulseRing.position.copy(pos);
            pulseRing.lookAt(new THREE.Vector3(0, 0, 0));
            geoLayer().add(pulseRing);
            airport._pulseRing = pulseRing;
        }

        airport._marker = marker;
        airport._ring = ring;
    });
}

function createTextSprite(text, color, options = {}) {
    const lines = String(text).split('\n');
    const multi = options.multiLine || lines.length > 1;
    const RES = options.resolution || 3;
    const mainSize = (options.fontSize || (multi ? 17 : 22)) * RES;
    const subSize = (options.subFontSize || 13) * RES;
    const weight = options.fontWeight || 'bold';
    const paddingX = (options.paddingX ?? 20) * RES;
    const paddingY = (options.paddingY ?? 10) * RES;
    const fontMain = `${weight} ${mainSize}px Segoe UI, Arial, sans-serif`;
    const fontSub = `500 ${subSize}px Segoe UI, Arial, sans-serif`;

    const measureCtx = document.createElement('canvas').getContext('2d');
    const lineWidth = (line, font) => {
        measureCtx.font = font;
        return measureCtx.measureText(line).width;
    };

    let maxW = 0;
    if (multi && lines.length >= 2) {
        maxW = Math.max(lineWidth(lines[0], fontMain), lineWidth(lines.slice(1).join(' '), fontSub));
    } else {
        maxW = lineWidth(lines[0], fontMain);
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(Math.max((options.canvasWidth || 0) * RES, maxW + paddingX * 2));
    canvas.height = Math.ceil((options.canvasHeight || 0) * RES || (multi ? mainSize + subSize + paddingY * 2 + 8 * RES : mainSize + paddingY * 2));
    const ctx = canvas.getContext('2d');

    ctx.textAlign = 'center';
    ctx.fillStyle = color;

    if (multi && lines.length >= 2) {
        ctx.font = fontMain;
        ctx.textBaseline = 'middle';
        ctx.fillText(lines[0], canvas.width / 2, canvas.height * 0.35);
        ctx.font = fontSub;
        ctx.globalAlpha = 0.92;
        ctx.fillText(lines.slice(1).join(' '), canvas.width / 2, canvas.height * 0.72);
        ctx.globalAlpha = 1;
    } else {
        ctx.font = fontMain;
        ctx.textBaseline = 'middle';
        ctx.fillText(lines[0], canvas.width / 2, canvas.height / 2);
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    const spriteMat = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
    });
    const sprite = new THREE.Sprite(spriteMat);

    const worldH = options.worldHeight ?? (multi ? 1.05 : 0.75);
    const aspect = canvas.width / canvas.height;
    const worldW = options.worldWidth ?? worldH * aspect;
    sprite.scale.set(worldW, worldH, 1);
    sprite.userData.labelScale = [worldW, worldH, 1];

    if (options.scale) {
        sprite.scale.set(options.scale[0], options.scale[1], options.scale[2] || 1);
        sprite.userData.labelScale = [...options.scale];
    }

    return sprite;
}

// ─── Flight Paths (Great Circle Arcs) ──────────────────
function latLonToUnit(lat, lon) {
    const phi = (90 - lat) * Math.PI / 180;
    const theta = (lon + 180) * Math.PI / 180;
    return new THREE.Vector3(
        -Math.sin(phi) * Math.cos(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.sin(theta)
    );
}

function greatCirclePoints(origin, dest, radius, segments = 36) {
    const v0 = latLonToUnit(origin.lat, origin.lon);
    const v1 = latLonToUnit(dest.lat, dest.lon);
    const omega = Math.acos(Math.max(-1, Math.min(1, v0.dot(v1))));
    const points = [];

    for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        let dir;
        if (omega < 1e-5) {
            dir = v0.clone();
        } else {
            const a = Math.sin((1 - t) * omega) / Math.sin(omega);
            const b = Math.sin(t * omega) / Math.sin(omega);
            dir = v0.clone().multiplyScalar(a).add(v1.clone().multiplyScalar(b));
        }
        const lift = 1 + 0.08 * Math.sin(t * Math.PI);
        points.push(dir.normalize().multiplyScalar(radius * lift));
    }
    return points;
}

// ─── Aircraft Shape Silhouettes for Flight Paths ──────────
const AIRCRAFT_SHAPE_CACHE = {}; // category → merged geometry

function createAircraftShape(category, color) {
    if (!AIRCRAFT_SHAPE_CACHE[category]) {
        const group = new THREE.Group();
        const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85 });

        if (category === 'wide-body') {
            // Fuselage: elongated capsule
            const body = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.18, 6), mat);
            body.rotation.z = Math.PI / 2;
            group.add(body);
            // Wings: wide span
            const wing = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.005, 0.35), mat);
            group.add(wing);
            // Tail
            const tail = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.06, 0.08), mat);
            tail.position.set(-0.09, 0.01, 0);
            group.add(tail);
        } else if (category === 'regional') {
            // Shorter fuselage, smaller wings
            const body = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.12, 6), mat);
            body.rotation.z = Math.PI / 2;
            group.add(body);
            const wing = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.004, 0.22), mat);
            group.add(wing);
            const tail = new THREE.Mesh(new THREE.BoxGeometry(0.015, 0.04, 0.06), mat);
            tail.position.set(-0.07, 0.01, 0);
            group.add(tail);
        } else if (category === 'business-jet') {
            // Sleek small body, swept wings
            const body = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.14, 6), mat);
            body.rotation.z = Math.PI / 2;
            group.add(body);
            const wing = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.004, 0.2), mat);
            group.add(wing);
        } else {
            // Default narrow-body: standard airliner shape
            const body = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.15, 6), mat);
            body.rotation.z = Math.PI / 2;
            group.add(body);
            const wing = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.004, 0.28), mat);
            group.add(wing);
            const tail = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.05, 0.07), mat);
            tail.position.set(-0.08, 0.01, 0);
            group.add(tail);
        }

        // Scale down for path dot size
        group.scale.set(1.2, 1.2, 1.2);
        AIRCRAFT_SHAPE_CACHE[category] = group;
    }

    // Return a clone of the cached group (each instance needs its own)
    const clone = new THREE.Group();
    AIRCRAFT_SHAPE_CACHE[category].children.forEach((child) => {
        clone.add(child.clone());
    });
    return clone;
}

function clearFlightPaths() {
    const layer = geoLayer();
    flightPaths.forEach((fp) => {
        fp.group.traverse((obj) => {
            if (obj.geometry) obj.geometry.dispose();
            if (obj.material) obj.material.dispose();
        });
        layer.remove(fp.group);
        fp.dots.forEach((d) => {
            if (d.label) {
                if (d.label.material?.map) d.label.material.map.dispose();
                if (d.label.material) d.label.material.dispose();
                layer.remove(d.label);
            }
            if (d.mesh) {
                d.mesh.traverse((obj) => {
                    if (obj.geometry) obj.geometry.dispose();
                    if (obj.material) obj.material.dispose();
                });
                layer.remove(d.mesh);
            }
        });
    });
    flightPaths = [];
}

function routesFromFlights(flights) {
    return (flights || [])
        .filter((f) => f.origin?.lat && f.dest?.lat)
        .map((f) => ({
            id: `flight-${f.id}`,
            callsign: f.callsign,
            origin: f.origin,
            dest: f.dest,
            progress: f.progress ?? 0.35,
            route_inferred: f.route_inferred,
        }));
}

function rebuildRoutesFromAPI(routes) {
    clearFlightPaths();
    const list = (routes || []).slice(0, 40);
    const layer = geoLayer();
    const COLORS = [0x00d4ff, 0x66ffcc, 0xffaa44];
    const ROUTE_RADIUS = 15.35;
    const MAX_ROUTE_DOTS = 12;

    list.forEach((route, index) => {
        const origin = route.origin;
        const dest = route.dest;
        if (!origin?.lat || !dest?.lat) return;

        const hue = index % COLORS.length;
        const v0 = latLonToUnit(origin.lat, origin.lon);
        const v1 = latLonToUnit(dest.lat, dest.lon);
        const omega = Math.acos(Math.max(-1, Math.min(1, v0.dot(v1))));
        const segments = Math.min(72, Math.max(24, Math.ceil((omega / Math.PI) * 64)));
        const points = greatCirclePoints(origin, dest, ROUTE_RADIUS, segments);

        const group = new THREE.Group();
        group.visible = showPaths;

        const glowGeo = new THREE.BufferGeometry().setFromPoints(points);
        const glowLine = new THREE.Line(
            glowGeo,
            new THREE.LineBasicMaterial({
                color: COLORS[hue],
                transparent: true,
                opacity: 0.2,
                depthTest: false,
            }),
        );
        group.add(glowLine);

        const coreGeo = new THREE.BufferGeometry().setFromPoints(points);
        const coreLine = new THREE.Line(
            coreGeo,
            new THREE.LineBasicMaterial({
                color: COLORS[hue],
                transparent: true,
                opacity: 0.55,
                depthTest: true,
            }),
        );
        group.add(coreLine);
        layer.add(group);

        const curve = new THREE.CatmullRomCurve3(points);
        const curvePoints = points.flatMap((p) => [p.x, p.y, p.z]);

        const cs = route.callsign || '';
        let cat = 'narrow-body';
        if (/^(BA|DL|AA|UA|WN|NK|SY)/.test(cs)) cat = 'narrow-body';
        else if (/^(EK|QR|SQ|EY|TK|LH|AF)/.test(cs)) cat = 'wide-body';
        else if (/^(AS|FX|AC|WS)/.test(cs)) cat = 'regional';

        const dots = [];
        if (dots.length < MAX_ROUTE_DOTS) {
            const shapeMesh = createAircraftShape(cat, COLORS[hue]);
            layer.add(shapeMesh);
            const dot = {
                mesh: shapeMesh,
                t: route.progress ?? 0.3,
                speed: 0.0008 + (index % 5) * 0.0002,
                curvePoints,
            };
            dots.push(dot);

            if (index < 8 && origin.icao && dest.icao) {
                const mid = points[Math.floor(points.length / 2)];
                const routeText = `${origin.icao} → ${dest.icao}`;
                const label = createTextSprite(routeText, '#e8f4ff', {
                    fontSize: 15,
                    fontWeight: '600',
                    paddingX: 32,
                    paddingY: 14,
                    worldHeight: 0.62,
                });
                label.position.copy(mid).multiplyScalar(1.02);
                label.visible = showLabels && showPaths;
                layer.add(label);
                dot.label = label;
            }
        }

        flightPaths.push({
            group,
            curve,
            dots,
            origin,
            dest,
            callsign: route.callsign,
            isBatched: false,
        });
    });

    flightPaths._routeList = list;
}

function createFlightPath(origin, dest) {
    const points = greatCirclePoints(origin, dest, 15.25);
    const curve = new THREE.CatmullRomCurve3(points);
    const lineGeo = new THREE.BufferGeometry().setFromPoints(points);
    const lineMat = new THREE.LineBasicMaterial({
        color: 0x00d4ff,
        transparent: true,
        opacity: 0.25,
    });
    const line = new THREE.Line(lineGeo, lineMat);
    const group = new THREE.Group();
    group.add(line);
    scene.add(group);
    flightPaths.push({ group, curve, dots: [], origin, dest });
}

// ─── Aircraft Markers ──────────────────────────────────
const AIRCRAFT_BASE_R = 15.35;
const AIRCRAFT_MAX_LIFT = 0.5;

function altToRadius(alt) {
    // FL0 → base, FL450 → base + max lift
    const ft = (alt > 20000) ? alt : (alt || 0) * 3.28084;
    return AIRCRAFT_BASE_R + Math.min(1, ft / 45000) * AIRCRAFT_MAX_LIFT;
}

function altToColor(alt) {
    const ft = (alt > 20000) ? alt : (alt || 0) * 3.28084;
    // FL0(0) → cyan, FL200 → green, FL350 → amber, FL450+ → orange
    const t = Math.min(1, ft / 45000);
    const h = 170 - t * 140; // hue: 170°(cyan) → 30°(orange)
    const s = 0.85;
    const l = Math.max(0.68, 0.58 + t * 0.14);
    const c = new THREE.Color().setHSL(h / 360, s, l);
    return c;
}

function ensureAircraftInstanced() {
    if (aircraftInstanced) return;
    const geo = new THREE.ConeGeometry(0.12, 0.35, 5);
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true });
    aircraftInstanced = new THREE.InstancedMesh(geo, mat, AIRCRAFT_CAP);
    aircraftInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    aircraftInstanced.instanceColor = new THREE.InstancedBufferAttribute(
        new Float32Array(AIRCRAFT_CAP * 3), 3
    );
    aircraftInstanced.frustumCulled = false;
    aircraftInstanced.count = 0;
    geoLayer().add(aircraftInstanced);

    // Glow ring layer for visible aircraft (enhances visibility at distance)
    const glowGeo = new THREE.RingGeometry(0.18, 0.28, 16);
    const glowMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide });
    aircraftGlowInstanced = new THREE.InstancedMesh(glowGeo, glowMat, AIRCRAFT_CAP);
    aircraftGlowInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    aircraftGlowInstanced.frustumCulled = false;
    aircraftGlowInstanced.count = 0;
    geoLayer().add(aircraftGlowInstanced);
}

function updateAircraftMarkers(flights) {
    ensureAircraftInstanced();
    const layer = geoLayer();
    aircraftMarkers.forEach((m) => layer.remove(m));
    aircraftTrails.forEach((t) => layer.remove(t));
    aircraftMarkers = [];
    aircraftTrails = [];

    const list = flights.slice(0, AIRCRAFT_CAP);
    aircraftFlightIndex = list;

    // Distance culling: hide aircraft on far side of globe when camera is zoomed out
    const camDir = camera.position.clone().normalize();
    const camDist = camera.position.length();
    const CULL_THRESHOLD = 35; // only cull when camera > 35 units from origin

    let visibleCount = 0;
    list.forEach((flight, i) => {
        const r = altToRadius(flight.altitude);
        const pos = latLonToVector3(flight.latitude, flight.longitude, r);
        const up = pos.clone().normalize();

        // Distance culling: skip if on far side of globe and camera is zoomed out
        let visible = true;
        if (camDist > CULL_THRESHOLD) {
            const dot = up.dot(camDir);
            if (dot < -0.15) visible = false; // facing away from camera
        }

        aircraftDummy.rotation.set(0, 0, 0);
        aircraftDummy.position.copy(pos);

        if (!visible) {
            // Set matrix to zero scale (invisible but keeps index valid)
            aircraftDummy.scale.set(0, 0, 0);
            aircraftDummy.updateMatrix();
            aircraftInstanced.setMatrixAt(i, aircraftDummy.matrix);
            return;
        }

        const heading = flight.heading || 0;
        // Compute forward direction tangent to globe surface at this lat/lon
        const headingRad = (heading * Math.PI) / 180;
        // North vector (tangent, pointing "up" toward pole).
        // Near the poles up ≈ (0,1,0) so the rejection is near-zero — fall back
        // to (0,0,-1) (arbitrary tangent) to avoid NaN from normalising a zero vector.
        const northRaw = new THREE.Vector3(0, 1, 0).sub(up.clone().multiplyScalar(up.y));
        const north = northRaw.lengthSq() > 1e-10 ? northRaw.normalize() : new THREE.Vector3(0, 0, -1);
        // East vector (tangent, pointing east)
        const east = new THREE.Vector3().crossVectors(up, north).normalize();
        // Forward = rotate north by heading degrees
        const forward = north.clone()
            .multiplyScalar(Math.cos(headingRad))
            .add(east.clone().multiplyScalar(Math.sin(headingRad)))
            .normalize();
        // Orient cone: tip along forward, body along surface normal
        const target = pos.clone().add(forward);
        aircraftDummy.scale.set(1, 1, 1);
        aircraftDummy.lookAt(target);
        aircraftDummy.rotateX(Math.PI / 2);
        aircraftDummy.updateMatrix();
        aircraftInstanced.setMatrixAt(i, aircraftDummy.matrix);

        const color = altToColor(flight.altitude);
        aircraftInstanced.instanceColor.setXYZ(i, color.r, color.g, color.b);

        // Glow ring: position at same location, face camera
        aircraftDummy.scale.set(1.5, 1.5, 1.5);
        aircraftDummy.rotation.set(0, 0, 0);
        aircraftDummy.position.copy(pos);
        aircraftDummy.lookAt(camera.position);
        aircraftDummy.updateMatrix();
        aircraftGlowInstanced.setMatrixAt(i, aircraftDummy.matrix);

        visibleCount++;
    });

    // Always mark dirty after writing new instance data
    aircraftInstanced.count = list.length;
    aircraftInstanced.instanceMatrix.needsUpdate = true;
    aircraftInstanced.instanceColor.needsUpdate = true;
    aircraftGlowInstanced.count = visibleCount;
    aircraftGlowInstanced.instanceMatrix.needsUpdate = true;

    // ─── Watchlist Rings (golden highlights for pinned flights) ──
    if (!watchlistRings) {
        watchlistRings = [];
        const ringGeo = new THREE.RingGeometry(0.25, 0.35, 32);
        const ringMat = new THREE.MeshBasicMaterial({ color: 0xffd700, transparent: true, opacity: 0.8, side: THREE.DoubleSide });
        watchlistRingsGeo = ringGeo;
        watchlistRingsMat = ringMat;
    }
    watchlistRings.forEach((r) => layer.remove(r));
    watchlistRings = [];

    const watchedFlights = getWatchedFlights();
    watchedFlights.forEach((wf) => {
        if (wf.latitude == null || wf.longitude == null) return;
        const r = altToRadius(wf.altitude);
        const pos = latLonToVector3(wf.latitude, wf.longitude, r);
        const ring = new THREE.Mesh(watchlistRingsGeo.clone(), watchlistRingsMat.clone());
        ring.position.copy(pos);
        ring.lookAt(new THREE.Vector3(0, 0, 0));
        layer.add(ring);
        watchlistRings.push(ring);
    });

    // ─── Flight Trails ──────────────────────────────────────
    const TRAIL_LENGTH = 8;
    const trailPositions = [];
    const trailColors = [];
    list.forEach((flight, i) => {
        if (i >= visibleCount || flight.altitude == null) return;
        // Re-derive visibility for this index to avoid stale `visible` var
        const r = altToRadius(flight.altitude);
        const pos = latLonToVector3(flight.latitude, flight.longitude, r);
        const up = pos.clone().normalize();
        let vis = true;
        if (camDist > CULL_THRESHOLD) {
            const dot = up.dot(camDir);
            if (dot < -0.15) vis = false;
        }
        if (!vis) return;
        const heading = flight.heading || 0;
        const headingRad = (heading * Math.PI) / 180;
        const north = new THREE.Vector3(0, 1, 0).sub(pos.clone().normalize().multiplyScalar(pos.y)).normalize();
        const east = new THREE.Vector3().crossVectors(pos.clone().normalize(), north).normalize();
        const forward = north.clone().multiplyScalar(Math.cos(headingRad)).add(east.clone().multiplyScalar(Math.sin(headingRad))).normalize();

        for (let j = 0; j < TRAIL_LENGTH; j++) {
            trailPositions.push(pos.x, pos.y, pos.z);
            const alpha = 1 - j / TRAIL_LENGTH;
            trailColors.push(0.3 * alpha, 0.8 * alpha, 1.0 * alpha); // cyan fade
        }
    });

    if (trailPositions.length > 0) {
        const trailGeo = new THREE.BufferGeometry();
        trailGeo.setAttribute('position', new THREE.Float32BufferAttribute(trailPositions, 3));
        trailGeo.setAttribute('color', new THREE.Float32BufferAttribute(trailColors, 3));
        const trailMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.45 });
        const trails = new THREE.LineSegments(trailGeo, trailMat);
        layer.add(trails);
        aircraftTrails.push(trails);
    }
}

// ─── Data Loading ──────────────────────────────────────
let lastFetchTime = 0;
const CACHE_TTL_MS = 240000; // 4-minute TTL for cached data (don't re-fetch if fresh)
let pendingRequest = null;

async function loadFlights(bustCache = false) {
    // Request deduplication: skip if a fetch is already in progress
    if (pendingRequest && !bustCache) return pendingRequest;

    const now = Date.now();
    const cacheAge = now - lastFetchTime;

    // TTL-based smart caching: if data is fresh and not forced refresh, skip
    if (!bustCache && cacheAge < CACHE_TTL_MS && flightsCache.length > 0) {
        return null;
    }

    try {
        const url = bustCache ? '/api/flights?refresh=1' : '/api/flights';
        pendingRequest = fetch(url).then(r => r.json());
        const data = await pendingRequest;
        lastFetchTime = Date.now();

        flightsCache = data.flights || [];

        // Enrich with aircraft type classification (client-side lookup)
        for (const f of flightsCache) {
            if (f.aircraft_type && !f.displayType) {
                f.displayType = resolveAircraftType(f.aircraft_type);
            }
        }

        document.getElementById('flight-count').textContent = data.count;
        const watchEl = document.getElementById('watched-count');
        if (watchEl) watchEl.textContent = String(watchlist.size);

        let routes = data.routes || [];
        if (!routes.length) {
            routes = routesFromFlights(flightsCache);
        }

        const routeEl = document.getElementById('route-count');
        if (routeEl) routeEl.textContent = String(routes.length);
        const srcEl = document.getElementById('data-source');
        if (srcEl) srcEl.textContent = data.source || 'live';
        const now = new Date(data.timestamp * 1000);
        document.getElementById('last-update').textContent =
            now.toLocaleTimeString('en-US', { hour12: false });

        updateAircraftMarkers(flightsCache);
        rebuildRoutesFromAPI(routes);

        updateFlightList(flightsCache, data.source);

        // Refresh heatmap if enabled
        if (showHeatmap) {
            updateHeatmap();
        }

    } catch (err) {
        console.error('Failed to load flights:', err);
    } finally {
        pendingRequest = null;
    }
}

function flightAirlineLabel(flight) {
    const name = flight.airline?.name || (typeof flight.airline === 'string' ? flight.airline : '');
    if (!name) return '';
    return `<div class="flight-airline">${esc(name)}</div>`;
}

function flightStatusDot(flight) {
    if (flight.progress == null || !flight.origin_icao || !flight.dest_icao) return '';
    const pct = Math.round(flight.progress * 100);
    const ring = 'box-shadow:0 0 0 1.5px rgba(255,255,255,0.92);';
    if (pct < 5) {
        return `<span class="status-dot" style="background:#4ade80;${ring}" title="Departed"></span>`;
    }
    if (pct > 95) {
        return `<span class="status-dot" style="background:#a78bfa;${ring}" title="Approaching"></span>`;
    }
    return `<span class="status-dot" style="background:#38bdf8;${ring}" title="En-route (${pct}%)"></span>`;
}

function flightProgressRow(flight) {
    if (flight.progress == null) return '';
    const pct = Math.round(flight.progress * 100);
    const fillW = pct === 0 ? 0 : Math.max(5, pct);
    let fillColor = '#38bdf8';
    if (pct < 5) fillColor = '#4ade80';
    else if (pct > 95) fillColor = '#a78bfa';
    return `<div class="flight-progress-row">
        <span class="flight-progress-pct">${pct}%</span>
        <div class="flight-progress-track"><div class="flight-progress-fill" style="width:${fillW}%;background:linear-gradient(90deg,${fillColor}cc,${fillColor});"></div></div>
    </div>`;
}

function updateFlightList(flights, source = 'live') {
    const list = document.getElementById('flight-list');
    list.innerHTML = '';

    // Build airline filter chips (top of sidebar)
    const airlines = {};
    flights.forEach((f) => {
        if (!f.airline) return;
        const name = f.airline.name || f.airline;
        if (!airlines[name]) airlines[name] = 0;
        airlines[name]++;
    });

    const sortedAirlineNames = Object.keys(airlines).sort((a, b) => airlines[b] - airlines[a]);
    if (sortedAirlineNames.length > 0) {
        const chipRow = document.createElement('div');
        chipRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;padding:6px 12px;border-bottom:1px solid rgba(255,255,255,0.08);';
        const clearChip = document.createElement('span');
        clearChip.className = 'airline-chip' + (activeAirlineFilter.size === 0 ? ' active' : '');
        clearChip.innerHTML = `<span class="count">${flights.length}</span> All`;
        clearChip.addEventListener('click', () => {
            activeAirlineFilter.clear();
            updateFlightList(flightsCache, source);
        });
        chipRow.appendChild(clearChip);

        sortedAirlineNames.slice(0, 15).forEach((name) => {
            const chip = document.createElement('span');
            chip.className = 'airline-chip' + (activeAirlineFilter.has(name) ? ' active' : '');
            chip.innerHTML = `${name} <span class="count">${airlines[name]}</span>`;
            chip.addEventListener('click', () => {
                if (activeAirlineFilter.has(name)) {
                    activeAirlineFilter.delete(name);
                } else {
                    activeAirlineFilter.add(name);
                }
                updateFlightList(flightsCache, source);
            });
            chipRow.appendChild(chip);
        });

        list.appendChild(chipRow);
    }

    const withRoute = flights.filter((f) => f.origin_icao && f.dest_icao);
    const header = document.createElement('div');
    header.className = 'flight-route';
    header.style.padding = '6px 12px';
    header.textContent = `Source: ${source} · ${withRoute.length} with route data`;
    list.appendChild(header);

    // Apply airline filter
    let filtered = flights;
    if (activeAirlineFilter.size > 0) {
        filtered = flights.filter((f) => f.airline && activeAirlineFilter.has(f.airline.name || f.airline));
    }

    // Apply manufacturer filter
    if (activeManufacturerFilter !== 'all') {
        filtered = filtered.filter((f) => {
            const typeInfo = f.displayType || resolveAircraftType(f.aircraft_type);
            return typeInfo && typeInfo.mfr === activeManufacturerFilter;
        });
    }

    // Apply search filter
    if (flightSearchQuery.length > 0) {
        const q = flightSearchQuery.toLowerCase();
        filtered = filtered.filter((f) => {
            const cs = (f.callsign || '').toLowerCase();
            const al = (f.airline?.name || f.airline || '').toLowerCase();
            return cs.includes(q) || al.includes(q);
        });
    }

    // Apply sort
    filtered.sort((a, b) => {
        let va, vb;
        switch (flightSortKey) {
            case 'callsign': va = a.callsign || ''; vb = b.callsign || ''; break;
            case 'altitude': va = a.altitude || 0; vb = b.altitude || 0; break;
            case 'speed': va = a.velocity || 0; vb = b.velocity || 0; break;
            case 'origin_icao': va = a.origin_icao || ''; vb = b.origin_icao || ''; break;
            default: va = a.callsign || ''; vb = b.callsign || '';
        }
        if (typeof va === 'string') return flightSortDir * va.localeCompare(vb);
        return flightSortDir * (va - vb);
    });

    // Build manufacturer filter chips row with flight counts
    if (MANUFACTURERS.length > 0) {
        const mfrRow = document.createElement('div');
        mfrRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:3px;padding:4px 12px;border-bottom:1px solid rgba(255,255,255,0.06);';

        // Count flights per manufacturer (from filtered set)
        const mfrCounts = {};
        MANUFACTURERS.forEach((m) => { mfrCounts[m.id] = 0; });
        filtered.forEach((f) => {
            const typeInfo = f.displayType || resolveAircraftType(f.aircraft_type);
            if (typeInfo && typeInfo.mfr in mfrCounts) {
                mfrCounts[typeInfo.mfr]++;
            }
        });

        MANUFACTURERS.forEach((m) => {
            const chip = document.createElement('span');
            chip.className = 'airline-chip' + (activeManufacturerFilter === m.id ? ' active' : '');
            chip.style.fontSize = '10px';
            chip.style.padding = '2px 6px';
            chip.textContent = `${m.label} (${mfrCounts[m.id]})`;
            chip.addEventListener('click', () => {
                activeManufacturerFilter = m.id;
                updateFlightList(flightsCache, source);
            });
            mfrRow.appendChild(chip);
        });
        list.appendChild(mfrRow);
    }

    // ─── Status + Type Filter Bar (after all filters) ──
    const statusCounts = { enroute: 0, departed: 0, approaching: 0 };
    filtered.forEach((f) => {
        if (f.progress != null && f.origin_icao && f.dest_icao) {
            const pct = Math.round(f.progress * 100);
            if (pct < 5) statusCounts.departed++;
            else if (pct > 95) statusCounts.approaching++;
            else statusCounts.enroute++;
        }
    });

    // Type counts from filtered set
    const typeCounts = {};
    filtered.forEach((f) => {
        if (!f.displayType) return;
        const cat = f.displayType.cat || 'other';
        typeCounts[cat] = (typeCounts[cat] || 0) + 1;
    });

    const hasStatusFilters = Object.values(statusCounts).some((v) => v > 0);
    if (hasStatusFilters || Object.keys(typeCounts).length > 0 || activeTypeFilter !== 'all') {
        const filterBar = document.createElement('div');
        filterBar.style.cssText = 'display:flex;flex-wrap:wrap;gap:3px;padding:4px 12px;border-bottom:1px solid rgba(255,255,255,0.06);';

        // Status chips
        const statusLabels = [
            { key: 'enroute', label: 'En-route', color: '#0ea5e9' },
            { key: 'departed', label: 'Departed', color: '#22c55e' },
            { key: 'approaching', label: 'Approaching', color: '#8b5cf6' },
        ];
        statusLabels.forEach(({ key, label, color }) => {
            const count = statusCounts[key];
            if (count === 0) return;
            const chip = document.createElement('span');
            const isActive = activeStatusFilter === key;
            chip.className = 'airline-chip' + (isActive ? ' active' : '');
            chip.style.borderColor = color;
            chip.innerHTML = `${label} <span class="count">${count}</span>`;
            chip.addEventListener('click', () => {
                if (activeStatusFilter === key) {
                    activeStatusFilter = null;
                } else {
                    activeStatusFilter = key;
                }
                updateFlightList(flightsCache, source);
            });
            filterBar.appendChild(chip);
        });

        // Type chips
        Object.entries(typeCounts).forEach(([cat, count]) => {
            const chip = document.createElement('span');
            const isActive = activeTypeFilter === cat;
            chip.className = 'airline-chip' + (isActive ? ' active' : '');
            chip.innerHTML = `${cat} <span class="count">${count}</span>`;
            chip.addEventListener('click', () => {
                if (activeTypeFilter === cat) {
                    activeTypeFilter = 'all';
                } else {
                    activeTypeFilter = cat;
                }
                updateFlightList(flightsCache, source);
            });
            filterBar.appendChild(chip);
        });

        // Clear all filters button
        const hasActiveFilters = (activeStatusFilter != null) || (activeTypeFilter !== 'all');
        if (hasActiveFilters) {
            const clearBtn = document.createElement('span');
            clearBtn.className = 'airline-chip';
            clearBtn.style.cssText += ';cursor:pointer;opacity:0.7;font-size:10px;';
            clearBtn.textContent = '✕ Clear filters';
            clearBtn.addEventListener('click', () => {
                activeStatusFilter = null;
                activeTypeFilter = 'all';
                updateFlightList(flightsCache, source);
            });
            filterBar.appendChild(clearBtn);
        }

        list.appendChild(filterBar);
    }

    // Apply status filter (after chip bar renders)
    if (activeStatusFilter) {
        filtered = filtered.filter((f) => {
            if (!f.progress || !f.origin_icao || !f.dest_icao) return false;
            const pct = Math.round(f.progress * 100);
            if (activeStatusFilter === 'departed') return pct < 5;
            if (activeStatusFilter === 'approaching') return pct > 95;
            return pct >= 5 && pct <= 95;
        });
    }

    // Apply type filter
    if (activeTypeFilter !== 'all') {
        filtered = filtered.filter((f) => f.displayType?.cat === activeTypeFilter);
    }

    // Search + sort controls row
    const ctrlRow = document.createElement('div');
    ctrlRow.style.cssText = 'display:flex;gap:4px;padding:4px 12px;border-bottom:1px solid rgba(255,255,255,0.06);';

    // Debounced search input (avoids full DOM rebuild on every keystroke)
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.placeholder = 'Search callsign/airline...';
    searchInput.style.cssText = 'flex:1;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.12);border-radius:4px;padding:3px 8px;color:#ccc;font-size:11px;outline:none;';
    searchInput.value = flightSearchQuery;
    searchInput.addEventListener('input', (e) => {
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        const val = e.target.value.trim();
        searchDebounceTimer = setTimeout(() => {
            flightSearchQuery = val;
            updateFlightList(flightsCache, source);
        }, 300); // debounce 300ms
    });
    ctrlRow.appendChild(searchInput);

    const sortBtns = ['callsign', 'altitude', 'speed'];
    sortBtns.forEach((key) => {
        const btn = document.createElement('button');
        btn.textContent = key.charAt(0).toUpperCase() + key.slice(1);
        btn.style.cssText = `background:${flightSortKey === key ? 'rgba(0,212,255,0.3)' : 'rgba(255,255,255,0.06)'};border:1px solid rgba(255,255,255,0.12);border-radius:4px;padding:3px 8px;color:${flightSortKey === key ? '#00d4ff' : '#889'};font-size:10px;cursor:pointer;`;
        btn.addEventListener('click', () => {
            if (flightSortKey === key) {
                flightSortDir *= -1; // toggle direction
            } else {
                flightSortKey = key;
                flightSortDir = 1;
            }
            updateFlightList(flightsCache, source);
        });
        ctrlRow.appendChild(btn);
    });

    list.appendChild(ctrlRow);

    // ─── Diff-based flight list rendering (avoids full DOM rebuild) ──
    const itemMap = new Map();
    list.querySelectorAll('.flight-item[data-flight-id]').forEach((el) => {
        itemMap.set(el.dataset.flightId, el);
    });

    // Render filtered/sorted flights (routes first, then by sort key)
    const sorted = [...filtered].sort((a, b) => {
        const ar = a.origin_icao ? 1 : 0;
        const br = b.origin_icao ? 1 : 0;
        return br - ar;
    });

    // Update header with filtered count
    if (header) {
        header.textContent = `Source: ${source} · ${withRoute.length} routes · ${sorted.length} flights`;
    }

    const fragment = document.createDocumentFragment();
    let addedCount = 0;
    let updatedCount = 0;
    const seenIds = new Set();

    sorted.slice(0, 50).forEach((flight) => {
        const fid = flight.id ?? `${flight.latitude}-${flight.longitude}-${flight.callsign}`;
        seenIds.add(fid);
        const route = flight.origin_icao && flight.dest_icao
            ? `${esc(flight.origin_icao)} → ${esc(flight.dest_icao)}`
            : 'Route unknown';
        const meta = flight.distance_mi
            ? `${flight.distance_mi.toLocaleString()} mi · ${flight.duration_label || ''}`
            : formatAltFt(flight.altitude);

        let statusDot = flightStatusDot(flight);

        let typeBadge = '';
        if (flight.displayType) {
            const catColor = flight.displayType.cat === 'wide-body' ? '#22d3ee' : flight.displayType.cat === 'regional' ? '#fbbf24' : flight.displayType.cat === 'superjumbo' ? '#c084fc' : '#60a5fa';
            typeBadge = `<span class="type-badge" style="background:${catColor}40;color:#f8fafc;border:1px solid ${catColor}99">${esc(flight.displayType.name)}</span>`;
        }

        const speed = flight.velocity || 0;
        let speedColor = '#4ade80';
        if (speed > 400) speedColor = '#f87171';
        else if (speed > 300) speedColor = '#fbbf24';

        const watched = isWatched(fid);
        const starIcon = watched ? '★' : '☆';
        const starColor = watched ? '#ffd700' : '#8899aa';
        const isInCompare = compareFlights.some((c) => c.fid === fid);
        const airlineLine = flightAirlineLabel(flight);
        const progressRow = flightProgressRow(flight);

        const existing = itemMap.get(fid);
        if (existing) {
            // Update in-place — no DOM thrashing
            existing.innerHTML = `
                <div style="display:flex;justify-content:space-between;align-items:center;">
                    <div style="display:flex;gap:4px;align-items:center;">
                        <button class="compare-btn" data-fid="${esc(fid)}" title="${isInCompare ? 'Remove from compare' : 'Add to compare'}" style="background:none;border:none;color:${isInCompare ? '#0ea5e9' : '#8899aa'};font-size:14px;cursor:pointer;padding:0 2px;line-height:1;">⇄</button>
                        <button class="watch-btn" data-fid="${esc(fid)}" title="${watched ? 'Remove from watchlist' : 'Add to watchlist'}" style="background:none;border:none;color:${starColor};font-size:14px;cursor:pointer;padding:0 2px;line-height:1;">${starIcon}</button>
                    </div>
                    <div style="flex:1;min-width:0;">
                        <div class="flight-callsign">${statusDot}${esc(flight.callsign || 'N/A')}</div>
                        ${airlineLine}
                        ${typeBadge ? `<div style="margin:2px 0 1px">${typeBadge}</div>` : ''}
                        <div class="flight-route">${route}</div>
                        <div class="flight-meta">${meta}</div>
                    </div>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;gap:8px;">
                    <div class="flight-altitude" style="color:${speedColor}">${speed.toFixed(0)} kts</div>
                    ${progressRow}
                </div>
            `;
            existing.style.borderLeftWidth = '3px';
            existing.style.borderLeftStyle = 'solid';
            existing.style.borderLeftColor = speedColor;
            // Re-attach click handlers (diff-based: preserve listeners)
            const starBtn = existing.querySelector('.watch-btn');
            if (starBtn) {
                starBtn.replaceWith(starBtn.cloneNode(false));
                const newStar = existing.querySelector('.watch-btn');
                if (newStar) {
                    newStar.addEventListener('click', (e) => { e.stopPropagation(); toggleWatch(flight); });
                }
            }
            const cmpBtn = existing.querySelector('.compare-btn');
            if (cmpBtn) {
                cmpBtn.replaceWith(cmpBtn.cloneNode(false));
                const newCmp = existing.querySelector('.compare-btn');
                if (newCmp) {
                    newCmp.addEventListener('click', (e) => { e.stopPropagation(); toggleCompare(flight); });
                }
            }
            updatedCount++;
        } else {
            // Create new item
            const item = document.createElement('div');
            item.className = 'flight-item';
            item.dataset.flightId = fid;
            item.style.borderLeftWidth = '3px';
            item.style.borderLeftStyle = 'solid';
            item.style.borderLeftColor = speedColor;
            item.innerHTML = `
                <div style="display:flex;justify-content:space-between;align-items:center;">
                    <div style="display:flex;gap:4px;align-items:center;">
                        <button class="compare-btn" data-fid="${esc(fid)}" title="${isInCompare ? 'Remove from compare' : 'Add to compare'}" style="background:none;border:none;color:${isInCompare ? '#0ea5e9' : '#8899aa'};font-size:14px;cursor:pointer;padding:0 2px;line-height:1;">⇄</button>
                        <button class="watch-btn" data-fid="${esc(fid)}" title="${watched ? 'Remove from watchlist' : 'Add to watchlist'}" style="background:none;border:none;color:${starColor};font-size:14px;cursor:pointer;padding:0 2px;line-height:1;">${starIcon}</button>
                    </div>
                    <div style="flex:1;min-width:0;">
                        <div class="flight-callsign">${statusDot}${esc(flight.callsign || 'N/A')}</div>
                        ${airlineLine}
                        ${typeBadge ? `<div style="margin:2px 0 1px">${typeBadge}</div>` : ''}
                        <div class="flight-route">${route}</div>
                        <div class="flight-meta">${meta}</div>
                    </div>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;gap:8px;">
                    <div class="flight-altitude" style="color:${speedColor}">${speed.toFixed(0)} kts</div>
                    ${progressRow}
                </div>
            `;

            item.addEventListener('click', (e) => {
                if (e.target.classList.contains('watch-btn') || e.target.classList.contains('compare-btn')) return;
                const pos = latLonToVector3(flight.latitude, flight.longitude, 25);
                animateCamera(pos, new THREE.Vector3(0, 0, 0));
                showFlightInfo(flight);
                if (flight.airline && flight.airline_fleet) {
                    const airlineName = flight.airline.name || flight.airline;
                    showFleetDetail(airlineName);
                }
            });

            const starBtn = item.querySelector('.watch-btn');
            starBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleWatch(flight); });

            const cmpBtn = item.querySelector('.compare-btn');
            cmpBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleCompare(flight); });

            fragment.appendChild(item);
            addedCount++;
        }
    });

    // Remove items no longer in sorted list (stale entries)
    itemMap.forEach((el, fid) => {
        if (!seenIds.has(fid)) el.remove();
    });

    list.appendChild(fragment);

    // "Show more" button with expand functionality
    if (sorted.length > 50) {
        let expanded = false;
        const moreBtn = document.createElement('div');
        moreBtn.style.cssText = 'padding:8px 12px;text-align:center;color:#667;font-size:11px;cursor:pointer;border-top:1px solid rgba(255,255,255,0.06);';
        const remaining = sorted.slice(50);
        moreBtn.textContent = `+${remaining.length} more flights (click to expand)`;
        moreBtn.addEventListener('click', () => {
            expanded = !expanded;
            if (expanded) {
                // Remove existing truncated items and show all
                const items = list.querySelectorAll('.flight-item');
                items.forEach((item) => item.remove());
                remaining.forEach((flight) => {
                    const route = flight.origin_icao && flight.dest_icao
                        ? `${esc(flight.origin_icao)} → ${esc(flight.dest_icao)}`
                        : 'Route unknown';
                    const meta = flight.distance_mi
                        ? `${flight.distance_mi.toLocaleString()} mi · ${flight.duration_label || ''}`
                        : formatAltFt(flight.altitude);

                    let statusDot = '';
                    if (flight.progress != null && flight.origin_icao && flight.dest_icao) {
                        const pct = Math.round(flight.progress * 100);
                        if (pct < 5) {
                            statusDot = `<span class="status-dot" style="background:#22c55e;" title="Departed"></span>`;
                        } else if (pct > 95) {
                            statusDot = `<span class="status-dot" style="background:#8b5cf6;" title="Approaching"></span>`;
                        } else {
                            statusDot = `<span class="status-dot" style="background:#0ea5e9;" title="En-route (${pct}%)"></span>`;
                        }
                    }

                    let typeBadge = '';
                    if (flight.displayType) {
                        const catColor = flight.displayType.cat === 'wide-body' ? '#06b6d4' : flight.displayType.cat === 'regional' ? '#f59e0b' : flight.displayType.cat === 'superjumbo' ? '#a855f7' : '#3b82f6';
                        typeBadge = `<span class="type-badge" style="background:${catColor}22;color:${catColor};border:1px solid ${catColor}44">${esc(flight.displayType.name)}</span>`;
                    }

                    const fid = flight.id ?? `${flight.latitude}-${flight.longitude}-${flight.callsign}`;
                    const watched = isWatched(fid);
                    const starIcon = watched ? '★' : '☆';
                    const starColor = watched ? '#ffd700' : '#556';

                    const item = document.createElement('div');
                    item.className = 'flight-item';
                    // Speed-based left border color coding (green=slow, yellow=medium, red=fast)
                    const speed2 = flight.velocity || 0;
                    let speedColor2 = '#22c55e';
                    if (speed2 > 400) speedColor2 = '#ef4444';
                    else if (speed2 > 300) speedColor2 = '#f59e0b';
                    item.style.borderLeftWidth = '3px';
                    item.style.borderLeftStyle = 'solid';
                    item.style.borderLeftColor = speedColor2;

                    item.innerHTML = `
                        <div style="display:flex;justify-content:space-between;align-items:center;">
                            <button class="watch-btn" data-fid="${esc(fid)}" title="${watched ? 'Remove from watchlist' : 'Add to watchlist'}" style="background:none;border:none;color:${starColor};font-size:14px;cursor:pointer;padding:0 2px;line-height:1;">${starIcon}</button>
                            <div style="flex:1;min-width:0;">
                                <div class="flight-callsign">${statusDot}${esc(flight.callsign || 'N/A')}</div>
                                ${typeBadge ? `<div style="margin:2px 0 1px">${typeBadge}</div>` : ''}
                                <div class="flight-route">${route}</div>
                                <div class="flight-meta">${meta}</div>
                            </div>
                        </div>
                        <div class="flight-altitude" style="color:${speedColor2}">${(flight.velocity || 0).toFixed(0)} kts</div>
                    `;

                    item.addEventListener('click', (e) => {
                        if (e.target.classList.contains('watch-btn')) return;
                        const pos = latLonToVector3(flight.latitude, flight.longitude, 25);
                        animateCamera(pos, new THREE.Vector3(0, 0, 0));
                        showFlightInfo(flight);
                        if (flight.airline && flight.airline_fleet) {
                            const airlineName = flight.airline.name || flight.airline;
                            showFleetDetail(airlineName);
                        }
                    });

                    const starBtn = item.querySelector('.watch-btn');
                    starBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleWatch(flight); });

                    list.appendChild(item);
                });
                moreBtn.textContent = `Show less`;
            } else {
                // Remove all items after the first 50
                const items = list.querySelectorAll('.flight-item');
                for (let i = 50; i < items.length; i++) {
                    items[i].remove();
                }
                moreBtn.textContent = `+${remaining.length} more flights (click to expand)`;
            }
        });
        list.appendChild(moreBtn);
    }
}

// ─── Camera Animation ──────────────────────────────────
function animateCamera(targetPos, lookAt) {
    const startPos = camera.position.clone();
    const startLookAt = controls.target.clone();
    const duration = 1000;
    const startTime = performance.now();

    function tick(now) {
        const elapsed = now - startTime;
        const t = Math.min(elapsed / duration, 1);
        const ease = 1 - Math.pow(1 - t, 3); // ease-out cubic

        camera.position.lerpVectors(startPos, targetPos, ease);
        controls.target.lerpVectors(startLookAt, lookAt, ease);

        if (t < 1) requestAnimationFrame(tick);
    }

    requestAnimationFrame(tick);
}

// ─── WebGPU UI overlay (vignette + scan shimmer) ───────
async function tryInitWebGPU() {
    if (!navigator.gpu) {
        console.log('WebGPU not available — HUD uses CSS only');
        return;
    }

    try {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) return;
        const device = await adapter.requestDevice();
        webGPUContext = device;

        const canvas = document.getElementById('webgpu-canvas');
        const context = canvas.getContext('webgpu');
        const format = navigator.gpu.getPreferredCanvasFormat();

        const resize = () => {
            const dpr = Math.min(window.devicePixelRatio, 2);
            canvas.width = Math.floor(window.innerWidth * dpr);
            canvas.height = Math.floor(window.innerHeight * dpr);
            context.configure({ device, format, alphaMode: 'premultiplied' });
        };
        resize();
        window.addEventListener('resize', resize);

        const shader = device.createShaderModule({
            code: `
                struct VertexOut { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
                @vertex fn vs(@builtin(vertex_index) i: u32) -> VertexOut {
                    var p = array<vec2<f32>, 6>(
                        vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0),
                        vec2(-1.0, 1.0), vec2(1.0, -1.0), vec2(1.0, 1.0)
                    );
                    var o: VertexOut;
                    o.pos = vec4(p[i], 0.0, 1.0);
                    o.uv = p[i] * 0.5 + 0.5;
                    return o;
                }
                @group(0) @binding(0) var<uniform> u: vec4<f32>;
                @fragment fn fs(in: VertexOut) -> @location(0) vec4<f32> {
                    let uv = in.uv;
                    let d = distance(uv, vec2(0.5));
                    let vignette = smoothstep(0.85, 0.25, d);
                    let scan = 0.04 * sin((uv.y + u.x) * 120.0);
                    let tint = vec3(0.0, 0.55, 0.9) * (0.08 + scan);
                    return vec4(tint * vignette, vignette * 0.35);
                }
            `,
        });

        const uniformBuffer = device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });

        const pipeline = device.createRenderPipeline({
            layout: 'auto',
            vertex: { module: shader, entryPoint: 'vs' },
            fragment: {
                module: shader,
                entryPoint: 'fs',
                targets: [{ format, blend: {
                    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
                    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                }}],
            },
            primitive: { topology: 'triangle-list' },
        });

        const bindGroup = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
        });

        webGPURender = (time) => {
            const data = new Float32Array([time * 0.001, 0, 0, 0]);
            device.queue.writeBuffer(uniformBuffer, 0, data);
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginRenderPass({
                colorAttachments: [{
                    view: context.getCurrentTexture().createView(),
                    loadOp: 'clear',
                    clearValue: { r: 0, g: 0, b: 0, a: 0 },
                    storeOp: 'store',
                }],
            });
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup);
            pass.draw(6);
            pass.end();
            device.queue.submit([encoder.finish()]);
        };

        console.log('WebGPU HUD overlay active');
    } catch (err) {
        console.log('WebGPU init failed:', err.message);
    }
}

// ─── Search ─────────────────────────────────────────────
function runSearch(queryRaw) {
    const searchResults = document.getElementById('search-results');
    const query = (queryRaw || '').trim().toLowerCase();
    if (query.length < 2) {
        searchResults.classList.remove('active');
        searchResults.innerHTML = '';
        return;
    }

    const flightHits = flightsCache
        .filter((f) => {
            const cs = (f.callsign || '').toLowerCase();
            const o = (f.origin_icao || '').toLowerCase();
            const d = (f.dest_icao || '').toLowerCase();
            return cs.includes(query) || o.includes(query) || d.includes(query);
        })
        .slice(0, 12);

    const airportHits = AIRPORTS.filter((a) =>
        a.icao.toLowerCase().includes(query)
        || (a.iata || '').toLowerCase().includes(query)
        || a.name.toLowerCase().includes(query)
        || a.city.toLowerCase().includes(query)
        || (a.country || '').toLowerCase().includes(query)
    ).slice(0, 10);

    if (!flightHits.length && !airportHits.length) {
        searchResults.innerHTML = '<div class="info-placeholder" style="padding:12px">No airports or flights match</div>';
        searchResults.classList.add('active');
        return;
    }

    const parts = [];
    if (flightHits.length) {
        parts.push('<div class="search-section">Flights</div>');
        parts.push(flightHits.map((f) => {
            const route = f.origin_icao && f.dest_icao
                ? `${esc(f.origin_icao)} → ${esc(f.dest_icao)}`
                : 'Position only';
            return `
                <div class="flight-item search-hit" data-search-type="flight" data-flight-id="${esc(String(f.id))}">
                    <div>
                        <div class="flight-callsign">${esc(f.callsign || String(f.id))}</div>
                        <div class="flight-route">${route}</div>
                    </div>
                    <div class="flight-altitude">${(f.velocity || 0).toFixed(0)} kts</div>
                </div>`;
        }).join(''));
    }
    if (airportHits.length) {
        parts.push('<div class="search-section">Airports</div>');
        parts.push(airportHits.map((a) => `
            <div class="flight-item search-hit" data-search-type="airport" data-icao="${esc(a.icao)}">
                <div>
                    <div class="flight-callsign">${esc(a.icao)}${a.iata ? ` / ${esc(a.iata)}` : ''}</div>
                    <div class="flight-route">${esc(a.name)}, ${esc(a.city)}</div>
                </div>
            </div>`).join(''));
    }

    searchResults.innerHTML = parts.join('');
    searchResults.classList.add('active');
}

function handleSearchPick(target) {
    const searchInput = document.getElementById('search-input');
    const searchResults = document.getElementById('search-results');
    const type = target.dataset.searchType;
    if (type === 'airport') {
        const airport = AIRPORTS.find((a) => a.icao === target.dataset.icao);
        if (!airport) return;
        const pos = latLonToVector3(airport.lat, airport.lon, 25);
        animateCamera(pos, new THREE.Vector3(0, 0, 0));
        showAirportInfo(airport);
    } else if (type === 'flight') {
        const flight = flightsCache.find((f) => String(f.id) === target.dataset.flightId);
        if (!flight) return;
        const pos = latLonToVector3(flight.latitude, flight.longitude, 25);
        animateCamera(pos, new THREE.Vector3(0, 0, 0));
        showFlightInfo(flight);
    }
    searchResults.classList.remove('active');
    searchInput.value = '';
}

function getRaycastTargets() {
    const targets = [...airportLabels];
    if (aircraftInstanced && aircraftInstanced.count > 0) {
        targets.push(aircraftInstanced);
    }
    return targets;
}

function runHoverRaycast(clientX, clientY, raycaster, mouse) {
    mouse.x = (clientX / window.innerWidth) * 2 - 1;
    mouse.y = -(clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(mouse, camera);
    const intersects = raycaster.intersectObjects(getRaycastTargets());
    const tooltip = document.getElementById('tooltip');
    if (!intersects.length) {
        tooltip.classList.remove('visible');
        return;
    }
    const hit = intersects[0];
    const obj = hit.object;
    if (obj === aircraftInstanced && hit.instanceId != null) {
        const f = aircraftFlightIndex[hit.instanceId];
        if (!f) return;
        const routeLine = f.origin_icao && f.dest_icao
            ? `${esc(f.origin_icao)} → ${esc(f.dest_icao)}`
            : 'Route resolving…';
        const airlineLine = f.airline ? `<br>${esc(f.airline)}` : '';
        tooltip.innerHTML = `<strong>${esc(f.callsign || 'Unknown')}</strong>${airlineLine}<br>${routeLine}<br>` +
            `Alt ${esc(formatAltFt(f.altitude))} · ${(f.velocity || 0).toFixed(0)} kts` +
            (f.distance_mi ? `<br>${esc(String(f.distance_mi))} mi · ETA ${esc(f.remaining_label || '—')}` : '');
        tooltip.style.left = `${clientX + 15}px`;
        tooltip.style.top = `${clientY - 10}px`;
        tooltip.classList.add('visible');
        return;
    }
    if (obj.userData.type === 'label') {
        const airport = obj.userData.data;
        tooltip.innerHTML = `<strong>${esc(airport.icao)}</strong><br>${esc(airport.name)}<br>${esc(airport.city)}, ${esc(airport.country || '')}`;
        tooltip.style.left = `${clientX + 15}px`;
        tooltip.style.top = `${clientY - 10}px`;
        tooltip.classList.add('visible');
    }
}

// ─── UI Events ─────────────────────────────────────────
function setupUIEvents() {
    // Toggle sidebar
    document.getElementById('toggle-sidebar').addEventListener('click', () => {
        document.getElementById('sidebar-left').classList.toggle('collapsed');
    });

    // Close right sidebar
    document.getElementById('close-sidebar').addEventListener('click', () => {
        document.getElementById('sidebar-right').classList.toggle('collapsed');
    });

    // Reset view
    document.getElementById('btn-reset').addEventListener('click', () => {
        animateCamera(new THREE.Vector3(0, 30, 60), new THREE.Vector3(0, 0, 0));
    });

    // Auto-rotate toggle
    const btnRotate = document.getElementById('btn-rotate');
    btnRotate.addEventListener('click', () => {
        autoRotate = !autoRotate;
        controls.autoRotate = autoRotate;
        btnRotate.classList.toggle('active', autoRotate);
    });

    // Labels toggle
    const btnLabels = document.getElementById('btn-labels');
    btnLabels.addEventListener('click', () => {
        showLabels = !showLabels;
        btnLabels.classList.toggle('active', showLabels);
        const camDist = camera.position.length() - 25;
        syncAirportAndRouteLabels(camDist);
    });

    // Paths toggle
    const btnPaths = document.getElementById('btn-paths');
    btnPaths.addEventListener('click', () => {
        showPaths = !showPaths;
        flightPaths.forEach((p) => {
            p.group.visible = showPaths;
            p.dots.forEach((d) => {
                d.mesh.visible = showPaths;
                if (d.label) d.label.visible = showLabels && showPaths;
            });
        });
        btnPaths.classList.toggle('active', showPaths);
    });

    const btnCountries = document.getElementById('btn-countries');
    if (btnCountries) {
        btnCountries.addEventListener('click', () => {
            showCountries = !showCountries;
            if (countryBorderGroup) countryBorderGroup.visible = showCountries;
            if (countryLabelGroup) countryLabelGroup.visible = showCountries;
            countryLabels.forEach((l) => { l.visible = showCountries; });
            btnCountries.classList.toggle('active', showCountries);
        });
        btnCountries.classList.add('active');
    }

    // Refresh data
    document.getElementById('btn-refresh').addEventListener('click', () => loadFlights(true));

    // Heatmap toggle
    const btnHeatmap = document.getElementById('btn-heatmap');
    if (btnHeatmap) {
        btnHeatmap.addEventListener('click', toggleHeatmap);
    }

    // Compare mode toggle
    const btnCompare = document.getElementById('btn-compare');
    if (btnCompare) {
        btnCompare.addEventListener('click', () => {
            compareMode = !compareMode;
            btnCompare.classList.toggle('active', compareMode);
            updateCompareUI();
        });
    }

    // Globe rotation speed control
    const btnSpeed = document.getElementById('btn-speed');
    if (btnSpeed) {
        let speedIdx = 0;
        btnSpeed.addEventListener('click', () => {
            speedIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
            globeSpeedMultiplier = SPEED_OPTIONS[speedIdx];
            btnSpeed.textContent = `🕐 ${globeSpeedMultiplier}x`;
        });
    }

    const searchInput = document.getElementById('search-input');
    const searchResults = document.getElementById('search-results');
    const searchBtn = document.getElementById('search-btn');

    searchInput.addEventListener('input', (e) => runSearch(e.target.value));
    searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            runSearch(searchInput.value);
        }
        if (e.key === 'Escape') {
            searchResults.classList.remove('active');
        }
    });
    searchBtn.addEventListener('click', () => runSearch(searchInput.value));

    searchResults.addEventListener('click', (e) => {
        const hit = e.target.closest('[data-search-type]');
        if (hit) handleSearchPick(hit);
    });

    document.addEventListener('click', (e) => {
        if (!e.target.closest('.search-panel')) {
            searchResults.classList.remove('active');
        }
    });

    // Window resize
    window.addEventListener('resize', () => {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    });

    // Raycasting for hover/click on globe objects
    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();

    renderer.domElement.addEventListener('mousemove', (e) => {
        lastPointer.x = e.clientX;
        lastPointer.y = e.clientY;
        if (!pendingRaycast) {
            pendingRaycast = true;
            requestAnimationFrame(() => {
                pendingRaycast = false;
                runHoverRaycast(lastPointer.x, lastPointer.y, raycaster, mouse);
            });
        }
    });

    renderer.domElement.addEventListener('click', async (e) => {
        mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
        mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;

        raycaster.setFromCamera(mouse, camera);
        const hits = raycaster.intersectObjects([...getRaycastTargets(), globe, cloudsMesh].filter(Boolean), false);

        if (hits.length > 0) {
            const hit = hits[0];
            const obj = hit.object;
            if (obj === aircraftInstanced && hit.instanceId != null) {
                const flight = aircraftFlightIndex[hit.instanceId];
                if (flight) showFlightInfo(flight);
                return;
            }
            if (obj.userData?.type === 'label') {
                showAirportInfo(obj.userData.data);
                return;
            }
            const surfaceHit = hits.find((h) => (
                h.object === globe
                || h.object === cloudsMesh
                || h.object.userData?.type === 'globe'
            ));
            if (surfaceHit) {
                const { lat, lon } = latLonFromGlobeHit(surfaceHit.point);
                const country = await resolveCountryAt(lat, lon);
                showLocationInfo(lat, lon, country);
            }
        }
    });

    if (showLabels) btnLabels.classList.add('active');
    btnPaths.classList.add('active');
    if (btnCountries && showCountries) btnCountries.classList.add('active');
}

function detailRow(label, value) {
    return `<div class="detail-row"><span class="detail-label">${esc(label)}</span><span class="detail-value">${esc(value)}</span></div>`;
}

function showFlightInfo(flight) {
    const title = document.getElementById('detail-panel-title');
    if (title) title.textContent = 'Flight Details';
    const panel = document.getElementById('airport-info');
    const origin = flight.origin;
    const dest = flight.dest;
    const progress = Math.round((flight.progress || 0) * 100);

    panel.innerHTML = `
        <div class="airport-detail flight-detail">
            <h4>${esc(flight.callsign || 'Unknown')}</h4>
            ${flight.airline ? detailRow('Airline', flight.airline) : ''}
            ${detailRow('Route', flight.route_label || (origin && dest ? `${esc(origin.icao)} → ${esc(dest.icao)}` : 'Unknown'))}
            ${origin ? detailRow('Departure', `${esc(origin.name)} (${esc(origin.city)}, ${esc(origin.country)})`) : ''}
            ${dest ? detailRow('Arrival', `${esc(dest.name)} (${esc(dest.city)}, ${esc(dest.country)})`) : ''}
            ${flight.distance_mi ? detailRow('Distance', `${flight.distance_mi.toLocaleString()} mi / ${flight.distance_km?.toLocaleString()} km (${flight.distance_nm} NM)`) : ''}
            ${flight.duration_label ? detailRow('Scheduled block', flight.duration_label) : ''}
            ${flight.remaining_label ? detailRow('Est. remaining', flight.remaining_label) : ''}
            ${detailRow('Altitude', formatAltFt(flight.altitude))}
            ${flight.vertical_speed != null ? detailRow('Vertical speed', `${(flight.vertical_speed > 0 ? '+' : '')}${flight.vertical_speed} ft/min`) : ''}
            ${flight.displayType ? `<div class="detail-row"><span class="detail-label">Aircraft</span><span class="aircraft-type-badge">${esc(flight.displayType.name)}</span> <span style="color:rgba(255,255,255,0.4);font-size:10px;margin-left:4px;">(${esc(flight.displayType.cat)})</span></div>` : ''}
            ${detailRow('Ground speed', `${(flight.velocity || 0).toFixed(0)} kts`)}
            ${detailRow('Heading', `${(flight.heading || 0).toFixed(0)}°`)}
            ${flight.route_inferred ? detailRow('Route source', 'Estimated (heading + nearest hubs)') : ''}
            ${flight.progress != null ? `<div class="progress-block"><div class="progress-label">En-route progress</div><div class="progress-bar flight"><div class="progress-fill" style="width:${progress}%"></div></div><div class="progress-caption">${progress}% flown</div></div>` : ''}
            ${buildAltitudeChart(flight)}
        </div>
    `;
    document.getElementById('sidebar-right').classList.remove('collapsed');
}

function buildAltitudeChart(flight) {
    const alt = flight.altitude || 0;
    const maxCruise = 42000; // typical max cruise FL420
    const ratio = Math.min(alt / maxCruise, 1);
    const barColor = ratio > 0.75 ? '#ef4444' : ratio > 0.5 ? '#f59e0b' : '#22c55e';

    // Enhanced chart with climb/descent phase indicator
    let phaseLabel = 'Cruise';
    let phaseColor = '#3b82f6';
    if (flight.vertical_speed != null) {
        const vs = flight.vertical_speed;
        if (vs > 500) { phaseLabel = 'Climbing'; phaseColor = '#22c55e'; }
        else if (vs < -500) { phaseLabel = 'Descending'; phaseColor = '#ef4444'; }
        else if (Math.abs(vs) <= 200) { phaseLabel = 'Cruise'; phaseColor = '#3b82f6'; }
    }

    return `
        <div class="progress-block">
            <div class="progress-label">Altitude profile — ${phaseLabel}</div>
            <div style="position:relative;height:18px;background:rgba(255,255,255,0.06);border-radius:3px;overflow:hidden;margin-top:4px;">
                <div style="height:100%;width:${ratio*100}%;background:${barColor};border-radius:3px;transition:width 0.3s;"></div>
            </div>
            <div class="progress-caption">${formatAltFt(alt)} / ${maxCruise.toLocaleString()} ft max cruise</div>
        </div>
    `;
}

function showLocationInfo(lat, lon, country) {
    const title = document.getElementById('detail-panel-title');
    if (title) title.textContent = 'Location';
    const panel = document.getElementById('airport-info');
    panel.innerHTML = `
        <div class="airport-detail">
            <h4>${esc(country || 'Open ocean / unknown')}</h4>
            ${detailRow('Country / region', country || '—')}
            ${detailRow('Latitude', `${lat.toFixed(4)}°`)}
            ${detailRow('Longitude', `${lon.toFixed(4)}°`)}
            <p class="info-hint">Click a flight or airport marker for route specifics.</p>
        </div>
    `;
    document.getElementById('sidebar-right').classList.remove('collapsed');
}

function showAirportInfo(airport) {
    const title = document.getElementById('detail-panel-title');
    if (title) title.textContent = 'Airport Details';
    const panel = document.getElementById('airport-info');
    panel.innerHTML = `
        <div class="airport-detail">
            <h4>${esc(airport.icao)}${airport.iata ? ` / ${esc(airport.iata)}` : ''}</h4>
            ${detailRow('Airport', airport.name)}
            ${detailRow('City', airport.city)}
            ${detailRow('Country', airport.country || '—')}
            ${detailRow('Latitude', `${airport.lat.toFixed(4)}°`)}
            ${detailRow('Longitude', `${airport.lon.toFixed(4)}°`)}
        </div>
    `;

    document.getElementById('sidebar-right').classList.remove('collapsed');
}

// ─── Loading Progress ──────────────────────────────────
function updateLoadingProgress(percent) {
    const fill = document.getElementById('loading-progress');
    if (fill) fill.style.width = percent + '%';
}

// ─── Animation Loop ────────────────────────────────────
function syncAirportAndRouteLabels(camDist) {
    const lodOk = camDist <= LABEL_LOD_FAR;
    const airportVisible = showLabels && lodOk;
    airportLabels.forEach((l) => {
        l.visible = airportVisible;
        if (airportVisible && l.scale) {
            const sizeFactor = Math.max(0.4, 1 - camDist * 0.02);
            const base = l.userData?.labelScale || (l.userData?.data?.city ? [3.4, 1.05, 1] : [3, 0.75, 1]);
            l.scale.set(sizeFactor * base[0], sizeFactor * base[1], 1);
        }
    });
    flightPaths.forEach((p) => {
        p.dots.forEach((d) => {
            if (d.label) d.label.visible = showLabels && showPaths && lodOk;
        });
    });
}

function animate() {
    requestAnimationFrame(animate);
    frameCount += 1;

    const elapsed = clock.getElapsedTime();
    clock.getDelta();

    if (starField && autoRotate) {
        starField.rotation.y += 0.0001;
    }

    if (autoRotate) {
        if (globe && globe.parent) {
            globe.parent.rotation.y += 0.00012 * globeSpeedMultiplier;
        }
        if (cloudsMesh) {
            cloudsMesh.rotation.y += 0.00004 * globeSpeedMultiplier;
        }
        if (atmosphereHalo) {
            atmosphereHalo.rotation.y += 0.00002 * globeSpeedMultiplier;
        }
    }

    if (earthShaderUniforms?.uSunDir && sunLight) {
        earthShaderUniforms.uSunDir.value.copy(sunLight.position).normalize();
    }

    if (webGPURender && frameCount % 3 === 0) {
        webGPURender(performance.now());
    }

    if (frameCount % 2 === 0) {
        AIRPORTS.forEach((airport, i) => {
            if (airport._ring) {
                const scale = 1 + Math.sin(elapsed * 2 + i) * 0.15;
                airport._ring.scale.set(scale, scale, scale);
            }
            // Animate major hub pulse rings
            if (airport._pulseRing) {
                const pulseScale = 1 + Math.sin(elapsed * 1.5 + i * 0.7) * 0.4;
                airport._pulseRing.scale.set(pulseScale, pulseScale, pulseScale);
                airport._pulseRing.material.opacity = 0.1 + Math.sin(elapsed * 1.5 + i * 0.7) * 0.08;
            }
        });
    }

    if (showPaths) {
        flightPaths.forEach((fp) => {
            fp.dots.forEach((dot) => {
                dot.t += dot.speed * globeSpeedMultiplier;
                if (dot.t > 1) dot.t -= 1;

                let pos, nextPos;
                // Handle batched paths: interpolate from curvePoints array
                if (dot.curvePoints && dot.curvePoints.length >= 6) {
                    const n = dot.curvePoints.length / 3 - 1;
                    const idx = Math.floor(dot.t * n);
                    const frac = dot.t * n - idx;
                    const i0 = Math.min(idx, n - 1) * 3;
                    const i1 = Math.min(idx + 1, n) * 3;
                    pos = new THREE.Vector3(
                        dot.curvePoints[i0] + (dot.curvePoints[i1] - dot.curvePoints[i0]) * frac,
                        dot.curvePoints[i0+1] + (dot.curvePoints[i1+1] - dot.curvePoints[i0+1]) * frac,
                        dot.curvePoints[i0+2] + (dot.curvePoints[i1+2] - dot.curvePoints[i0+2]) * frac,
                    );
                    // Compute tangent from next point for orientation
                    const ni = Math.min(idx + 1, n) * 3;
                    const nj = Math.min(Math.min(idx + 2, n), n) * 3;
                    if (ni < dot.curvePoints.length - 3 && nj < dot.curvePoints.length - 3) {
                        nextPos = new THREE.Vector3(
                            dot.curvePoints[ni] + (dot.curvePoints[ni+3] - dot.curvePoints[ni]) * frac,
                            dot.curvePoints[ni+1] + (dot.curvePoints[ni+4] - dot.curvePoints[ni+1]) * frac,
                            dot.curvePoints[ni+2] + (dot.curvePoints[ni+5] - dot.curvePoints[ni+2]) * frac,
                        );
                    }
                } else if (fp.curve) {
                    pos = fp.curve.getPoint(dot.t);
                    nextPos = fp.curve.getPoint(Math.min(1, dot.t + 0.01));
                }

                if (!pos) return;
                dot.mesh.position.copy(pos);

                // Orient aircraft nose along path tangent with proper banking
                if (nextPos && pos.distanceTo(nextPos) > 0.001) {
                    const tangent = nextPos.clone().sub(pos).normalize();
                    const up = pos.clone().normalize(); // radial outward from globe center
                    
                    // Calculate bank angle based on curve curvature for realistic banking
                    let bankAngle = 0;
                    if (dot.curvePoints && dot.curvePoints.length >= 9) {
                        const n = dot.curvePoints.length / 3 - 1;
                        const idx = Math.floor(dot.t * n);
                        // Get previous point for curvature calculation
                        const prevIdx = Math.max(0, idx - 1) * 3;
                        const currIdx = idx * 3;
                        if (prevIdx + 2 < dot.curvePoints.length && currIdx + 2 < dot.curvePoints.length) {
                            const prevPoint = new THREE.Vector3(
                                dot.curvePoints[prevIdx],
                                dot.curvePoints[prevIdx + 1],
                                dot.curvePoints[prevIdx + 2]
                            );
                            const currTangent = pos.clone().sub(prevPoint).normalize();
                            // Bank angle proportional to curvature (cross product magnitude)
                            bankAngle = Math.atan2(
                                up.dot(new THREE.Vector3().crossVectors(currTangent, tangent)),
                                currTangent.dot(tangent)
                            ) * 0.5; // Scale down for subtler banking
                        }
                    }
                    
                    dot.mesh.lookAt(pos.clone().add(tangent));
                    // Apply bank rotation around forward axis
                    dot.mesh.rotateZ(bankAngle);
                    // Align aircraft body (z-axis in createAircraftShape) with tangent
                    const right = up.clone().cross(tangent).normalize();
                    const newUp = tangent.clone().cross(right);
                    dot.mesh.up.copy(newUp);
                }

                // Fade opacity based on position along path (fade in/out at edges)
                const fadeInOut = Math.max(0.35, Math.sin(dot.t * Math.PI));
                // Handle both single material and group children
                if (dot.mesh.material) {
                    dot.mesh.material.opacity = fadeInOut * 0.85;
                } else {
                    dot.mesh.children.forEach((child, childIdx) => {
                        if (child.material) {
                            // Make wings slightly more transparent than fuselage for depth
                            const childOpacity = childIdx === 0 ? fadeInOut * 0.9 : fadeInOut * 0.7;
                            child.material.opacity = childOpacity;
                        }
                    });
                }

                // Show/hide route label based on camera distance and path progress
                if (dot.label) {
                    if (!showLabels || !showPaths) {
                        dot.label.visible = false;
                    } else {
                        const camDist = camera.position.length();
                        const labelVisible = camDist < 40 && fadeInOut > 0.3;
                        dot.label.visible = labelVisible;
                        if (labelVisible) {
                            const scaleFactor = Math.max(0.5, 1 - (camDist - 25) * 0.03);
                            const base = dot.label.userData?.labelScale || [2, 0.5, 1];
                            dot.label.scale.set(scaleFactor * base[0], scaleFactor * base[1], 1);
                        }
                    }
                }
            });
        });
    }

    controls.update();

    // Airport + route ICAO/city labels (Labels toggle)
    if (airportLabels.length > 0) {
        const camDist = camera.position.length() - 25;
        syncAirportAndRouteLabels(camDist);

        if (countryLabels.length > 0) {
            const countriesVisible = showCountries && camDist < LABEL_LOD_FAR + 45;
            const countrySize = Math.max(0.55, 1 - camDist * 0.012);
            countryLabels.forEach((l) => {
                l.visible = countriesVisible;
                if (countriesVisible && l.scale) {
                    const base = l.userData.baseScale || [2.0, 0.5, 1];
                    l.scale.set(countrySize * base[0], countrySize * base[1], 1);
                }
            });
        }

        // Clustering when zoomed out (only if airport labels enabled).
        // Rebuild only when camera distance changes noticeably to avoid creating
        // a new CanvasTexture + SpriteMaterial every frame (GPU memory leak).
        const wantClusters = showLabels && camDist > 60 && airportLabels.length > 20;
        const distChanged = Math.abs(camDist - lastClusterCamDist) > 1;
        if (!wantClusters || distChanged) {
            // Remove and dispose previous cluster sprites
            const layer = geoLayer();
            clusterSprites.forEach((s) => {
                if (s.material?.map) s.material.map.dispose();
                if (s.material) s.material.dispose();
                layer.remove(s);
            });
            clusterSprites = [];
        }
        if (wantClusters && distChanged) {
            lastClusterCamDist = camDist;
            const sizeFactor = Math.max(0.4, 1 - camDist * 0.02);
            const CLUSTER_RADIUS = 8; // degrees
            const clusters = [];
            const used = new Set();

            airportLabels.forEach((label, i) => {
                if (used.has(i)) return;
                const data = label.userData?.data;
                if (!data || !data.lat) return;

                const cluster = [i];
                used.add(i);

                airportLabels.forEach((otherLabel, j) => {
                    if (used.has(j) || i === j) return;
                    const otherData = otherLabel.userData?.data;
                    if (!otherData || !otherData.lat) return;

                    const dLat = Math.abs(data.lat - otherData.lat);
                    const dLon = Math.abs(data.lon - otherData.lon);
                    if (dLat < CLUSTER_RADIUS && dLon < CLUSTER_RADIUS) {
                        cluster.push(j);
                        used.add(j);
                    }
                });

                if (cluster.length > 1) {
                    clusters.push({ indices: cluster, count: cluster.length });
                }
            });

            // Hide individual labels in clusters and show a single cluster marker
            const layer = geoLayer();
            clusters.forEach((cl) => {
                cl.indices.forEach((idx) => {
                    if (airportLabels[idx]) airportLabels[idx].visible = false;
                });

                let avgLat = 0, avgLon = 0;
                cl.indices.forEach((idx) => {
                    const data = airportLabels[idx]?.userData?.data;
                    if (data) {
                        avgLat += data.lat || 0;
                        avgLon += data.lon || 0;
                    }
                });
                avgLat /= cl.count;
                avgLon /= cl.count;

                const pos = latLonToVector3(avgLat, avgLon, 15.4);
                const clusterSprite = createTextSprite(`${cl.count} airports`, '#ffdd88');
                clusterSprite.position.copy(pos).multiplyScalar(1.06);
                clusterSprite.scale.set(sizeFactor * 2.5, sizeFactor * 0.6, 1);
                layer.add(clusterSprite);
                clusterSprites.push(clusterSprite);
            });
        }
    }

    // Animate watchlist rings (golden pulse for pinned flights)
    if (watchlistRings.length > 0) {
        watchlistRings.forEach((ring, i) => {
            const scale = 1 + Math.sin(elapsed * 3 + i * 1.5) * 0.2;
            ring.scale.set(scale, scale, scale);
            ring.material.opacity = 0.5 + Math.sin(elapsed * 3 + i * 1.5) * 0.3;
        });
    }

    // ─── Frustum Culling for Trails + Dots ──
    if (frameCount % 2 === 0) {
        const frustum = new THREE.Frustum();
        const projMatrix = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        frustum.setFromProjectionMatrix(projMatrix);

        // Hide path dots for culled aircraft (aircraft matrices already handled by distance culling)
        flightPaths.forEach((fp) => {
            fp.dots.forEach((dot) => {
                if (dot.mesh && dot.mesh.position) {
                    const inFrustum = frustum.containsPoint(dot.mesh.position);
                    const behindGlobe = dot.mesh.position.dot(camera.position.clone().normalize()) < 0;
                    dot.mesh.visible = inFrustum && !behindGlobe;
                }
            });
        });

        // Frustum cull for trails (aircraftTrails array)
        if (window.aircraftTrails) {
            aircraftTrails.forEach((trail) => {
                if (trail && trail.visible !== undefined) {
                    const inFrustum = frustum.containsPoint(trail.position || new THREE.Vector3());
                    trail.visible = inFrustum;
                }
            });
        }
    }

    renderer.render(scene, camera);
}

// ─── Start ─────────────────────────────────────────────
loadWatchlist(); // restore pinned flights from localStorage before init
init().catch(err => {
    console.error('Failed to initialize SkyPulse:', err);
    document.getElementById('loading-screen').innerHTML = `
        <div class="loader-container">
            <h1 style="color: #ff4444;">Initialization Failed</h1>
            <p>${err.message}</p>
        </div>
    `;
});
