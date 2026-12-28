import { Stage } from './stage.js';
import { mountStage } from './stage-controls.js';
import * as THREE from '../lib/three.module.js';
import { MannequinRenderer } from './mannequin-renderer.js';
import { MannequinEditor }   from './mannequin-editor.js';
import { ComfyuiBridge }     from './comfyui-bridge.js';
import { defaultScene, jsonToScene } from './mannequin-model.js';
import { PoseLibrary } from './panels/pose-library.js';
import { ProportionsPanel } from './panels/proportions-panel.js';
import { BustDebugPanel } from './panels/bust-debug-panel.js';
import { OverlaysPanel } from './panels/overlays-panel.js';
import { HandsPanel } from './panels/hands-panel.js';
import { AppStore, defaultState } from './app-store.js';
import { CommandHistory, SetBgImageCommand } from './commands.js';
import { parseCustomGLB, setCustomGLB, clearCustomGLB } from './geometry-adapter-gltf.js';
import { PropsPanel } from './panels/props-panel.js';
import { PropsController } from './props-controller.js';
import { AddPropCommand, RemovePropCommand } from './commands.js';
import { libraryEntry } from './props.js';

const params = new URLSearchParams(location.search);
const mode   = params.get('mode') ?? 'standalone';

// ── Store + History ────────────────────────────────────────────────────────────
const gender = params.get('gender') ?? 'F';
const store   = new AppStore(defaultState(gender));
const history = new CommandHistory(20);

const canvas   = document.getElementById('c');
if (!canvas) throw new Error('[Mannequin] canvas #c not found — index.html may be stale; hard-refresh (Cmd+Shift+R).');
const renderer = new MannequinRenderer(canvas, store);
const editor   = new MannequinEditor(renderer, canvas, store);
const poseLib  = new PoseLibrary(editor, renderer);
poseLib.mount(document.body);

const propsPanel = new ProportionsPanel(store, history);
propsPanel.mount(document.body);

const bustDbg = new BustDebugPanel(store, history);
bustDbg.mount(document.body);

const overlaysPanel = new OverlaysPanel(store, history);
overlaysPanel.mount(document.body);

const handsPanel = new HandsPanel(editor);
handsPanel.mount(document.body);

// ── Props panel ────────────────────────────────────────────────────────────────
const propsController = new PropsController(renderer);
const objectsPanelApi = {
    addLibraryProp(id) {
        const entry = libraryEntry(id);
        if (!entry) return;
        const propState = { id: 'p-' + Date.now(), source: 'lib', ref: id,
            bone: entry.defaultBone, position: [0,0,0], rotation: [0,0,0,1], scale: 1 };
        history.execute(new AddPropCommand(propState), store);
        propsController.realize(propState).then(() => objectsPanel.refresh());
    },
    addUpload(filename, buf) {
        const missingMatch = propsController.missingProps()
            .find(m => m.source === 'upload' && m.ref === filename && store.getState().props.some(p => p.id === m.id));
        if (missingMatch) {
            // recover the existing (missing) prop at its saved transform
            propsController.addUpload(missingMatch, buf).then(() => objectsPanel.refresh());
            return;
        }
        const propState = { id: 'p-' + Date.now(), source: 'upload', ref: filename,
            bone: 'hand_R', position: [0,0,0], rotation: [0,0,0,1], scale: 1 };
        history.execute(new AddPropCommand(propState), store);
        propsController.addUpload(propState, buf).then(() => objectsPanel.refresh());
    },
    removeProp(id) {
        const prop = store.getState().props?.find(p => p.id === id);
        if (!prop) return;
        history.execute(new RemovePropCommand(prop), store);
        propsController.remove(id);
        objectsPanel.refresh();
    },
    selectProp(_id) {
        // TODO gizmo select wired in PR8
    },
    listProps() {
        const missing = propsController.missingProps();
        return (store.getState().props ?? []).map(p => ({
            id: p.id, ref: p.ref, bone: p.bone,
            missing: missing.some(m => m.id === p.id),
        }));
    },
};
const objectsPanel = new PropsPanel(objectsPanelApi);
objectsPanel.mount(document.body);
// Keep the 3-D props in sync with the store: drop removed props, apply transform/bone
// changes (covers TransformPropCommand undo/redo, bone dropdown, AddPropCommand undo).
// New props are realized by the panel api on add — NOT here (avoids double-realize).
store.subscribe(() => {
    const desired = store.getState().props ?? [];
    const ids = new Set(desired.map(p => p.id));
    for (const id of [...renderer.props.keys()]) {
        if (!ids.has(id)) renderer.removeProp(id);
    }
    for (const p of desired) {
        if (renderer.props.has(p.id)) renderer.updatePropTransform(p);
    }
    objectsPanel.refresh();
});

// Realize every prop in the store (scene load): library props attach; uploaded props
// autoload from the IndexedDB cache, else are tracked as missing. Live add/remove go
// through the panel api directly, so this is only for bulk scene-load.
async function realizeAllProps() {
    for (const p of store.getState().props ?? []) {
        await propsController.realize(p);
    }
    objectsPanel.refresh();
}

const btnOverlays = document.getElementById('btn-overlays');
// (panel toggles wired together below via the side-panel coordinator)

// ── Background image picker ────────────────────────────────────────────────────
document.getElementById('bg-file-input')?.addEventListener('change', e => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
        const prev = store.getState().bgImage;
        history.execute(
            new SetBgImageCommand(prev, { ...prev, dataUrl: ev.target.result }),
            store
        );
    };
    reader.readAsDataURL(file);
    e.target.value = '';
});

// ── Custom model loader ────────────────────────────────────────────────────────
const btnCustomModel   = document.getElementById('btn-custom-model');
const customModelInput = document.getElementById('custom-model-input');
let _customModelName   = null;

btnCustomModel?.addEventListener('click', () => customModelInput?.click());

customModelInput?.addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    customModelInput.value = '';
    btnCustomModel.disabled = true;
    showLoading(`Loading ${file.name}…`);
    try {
        const buf     = await file.arrayBuffer();
        const nodeMap = await parseCustomGLB(buf);
        setCustomGLB(nodeMap);
        _customModelName = file.name;
        await stage.enqueue(() => editor.buildMannequin('custom', null));
        btnCustomModel.classList.add('active');
        btnCustomModel.title = `Custom: ${file.name} — click to replace`;
    } catch (err) {
        loadingMsg.textContent = `Failed — ${err.message}`;
        loadingMsg.style.color = '#f44';
        return;
    } finally {
        btnCustomModel.disabled = false;
        hideLoading();
    }
});

function resetCustomModel() {
    if (!_customModelName) return;
    clearCustomGLB();
    _customModelName = null;
    btnCustomModel.classList.remove('active');
    btnCustomModel.title = 'Load custom GLB humanoid model';
}

// ── Loading overlay ────────────────────────────────────────────────────────────
// Null-safe: these run during init (before the ComfyUI bridge is created), so a
// missing overlay element must never throw and block bridge setup.
const loadingOverlay = document.getElementById('loading-overlay');
const loadingMsg     = document.getElementById('loading-msg');
function showLoading(msg = 'Loading model…') {
    if (loadingMsg) loadingMsg.textContent = msg;
    loadingOverlay?.classList.remove('hidden');
}
function hideLoading() { loadingOverlay?.classList.add('hidden'); }

// ── Initial model load ─────────────────────────────────────────────────────────
const stage = new Stage(editor, renderer, store, realizeAllProps);
let initScene = null;
try {
    const sceneParam = new URLSearchParams(location.hash.slice(1)).get('scene') ?? params.get('scene');
    if (sceneParam) {
        const parsed = JSON.parse(sceneParam);
        initScene = jsonToScene(JSON.stringify({...defaultScene(gender), ...parsed}));
    }
} catch { /* malformed */ }

showLoading(`Loading ${gender === 'F' ? 'female' : 'male'} model…`);
try {
    await stage.restore(initScene ?? defaultScene(gender));
    mountStage(stage);
    hideLoading();
} catch (err) {
    if (loadingMsg) {
        loadingMsg.textContent = `Failed to load model — ${err.message}`;
        loadingMsg.style.color = '#f44';
    }
    const spinner = document.querySelector('.spinner');
    if (spinner) spinner.style.display = 'none';
}

// ── Toolbar ────────────────────────────────────────────────────────────────────
const btnGender = document.getElementById('btn-gender');
if (btnGender) btnGender.textContent = editor.gender;
btnGender?.addEventListener('click', async () => {
    if (btnGender.disabled) return;
    btnGender.disabled = true;
    resetCustomModel();
    const curGender = (editor.gender === 'F' || editor.gender === 'M') ? editor.gender : btnGender.textContent;
    const next = curGender === 'F' ? 'M' : 'F';
    showLoading(`Loading ${next === 'F' ? 'female' : 'male'} model…`);
    try {
        await stage.setGender(next);
    } finally {
        btnGender.disabled = false;
        hideLoading();
    }
});

document.getElementById('btn-undo')?.addEventListener('click', () => editor.undo());
document.getElementById('btn-redo')?.addEventListener('click', () => editor.redo());
document.getElementById('btn-reset')?.addEventListener('click', () => editor.resetPose());
document.getElementById('btn-mirror-lr')?.addEventListener('click', () => editor.mirrorPose('L_to_R'));
document.getElementById('btn-mirror-rl')?.addEventListener('click', () => editor.mirrorPose('R_to_L'));
let randomMode = 'safe';
const btnRandomMode = document.getElementById('btn-random-mode');
btnRandomMode?.addEventListener('click', () => {
    randomMode = randomMode === 'safe' ? 'wild' : 'safe';
    btnRandomMode.textContent = randomMode === 'safe' ? '🔒' : '🔓';
    btnRandomMode.classList.toggle('wild', randomMode === 'wild');
    btnRandomMode.title = randomMode === 'safe'
        ? 'Safe: anatomical limits  |  click for Wild'
        : 'Wild: anything goes  |  click for Safe';
});
document.getElementById('btn-random')?.addEventListener('click', () => editor.generateRandomPose(randomMode));

const btnProps = document.getElementById('btn-props');

// ── Docked side panels — only one open at a time (Poses ⟷ Model) ─────────────────
// Floating panels (Overlays, Bust) stay independent and are wired separately below.
const SIDE_PANELS = [
    { panel: poseLib,      btn: document.getElementById('btn-poses') },
    { panel: propsPanel,   btn: btnProps },
    { panel: handsPanel,   btn: document.getElementById('btn-hands') },
    { panel: objectsPanel, btn: document.getElementById('btn-objects') },
];
function toggleSidePanel(target) {
    const willOpen = !target.panel.isVisible();
    for (const e of SIDE_PANELS) {
        const open = (e === target) && willOpen;
        open ? e.panel.show() : e.panel.hide();
        if (e.btn) e.btn.classList.toggle('active', open);
    }
}
for (const e of SIDE_PANELS) {
    if (e.btn) e.btn.addEventListener('click', () => toggleSidePanel(e));
}

// ── IK toggle ────────────────────────────────────────────────────────────────
const btnIK = document.getElementById('btn-ik');
btnIK?.addEventListener('click', () => {
    const next = !editor.ikMode;
    editor.setIKMode(next);
    btnIK.classList.toggle('active', next);
});

// ── Floating panels — independent toggles ───────────────────────────────────────
// All wiring below is null-safe: a missing toolbar button (e.g. an embedded host
// serving a cached older index.html) must NEVER crash init — the 3-D editor and the
// ComfyUI bridge are created further down and have to run regardless.
document.getElementById('btn-bust-dbg')?.addEventListener('click', () => bustDbg.toggle());
btnOverlays?.addEventListener('click', () => {
    overlaysPanel.toggle();
    btnOverlays.classList.toggle('active', overlaysPanel.isVisible());
});

const btnColors = document.getElementById('btn-colors');
// Cycle: OpenPose (colored bones) → Flat (grey joint balls) → All (bones + balls)
const JOINT_MODE_CYCLE = ['openpose', 'flat', 'all'];
const JOINT_MODE_LABEL = { openpose: 'OpenPose', flat: 'Flat', all: 'All' };
btnColors?.addEventListener('click', () => {
    const current = store.getState().jointColorMode;
    const next    = JOINT_MODE_CYCLE[(JOINT_MODE_CYCLE.indexOf(current) + 1) % JOINT_MODE_CYCLE.length];
    store.setState({ jointColorMode: next });
    btnColors.textContent = JOINT_MODE_LABEL[next];
    btnColors.classList.toggle('active', next !== 'flat');
});

// ── Mini overflow menu (⋯) ──────────────────────────────────────────────────────
const btnMore  = document.getElementById('btn-more');
const moreMenu = document.getElementById('more-menu');
if (btnMore && moreMenu) {
    const closeMoreMenu = () => { moreMenu.classList.remove('open'); btnMore.classList.remove('open'); };
    btnMore.addEventListener('click', e => {
        e.stopPropagation();
        const open = moreMenu.classList.toggle('open');
        btnMore.classList.toggle('open', open);
    });
    // Close after picking any tool inside the menu
    moreMenu.addEventListener('click', () => closeMoreMenu());
    // Close when clicking anywhere else
    document.addEventListener('click', e => {
        if (moreMenu.classList.contains('open') &&
            !moreMenu.contains(e.target) && e.target !== btnMore) {
            closeMoreMenu();
        }
    });
}

// ── Reactive overlay updates ───────────────────────────────────────────────────
store.subscribe(state => {
    const bgImg = document.getElementById('bg-image');
    if (!bgImg) return;
    const { dataUrl, opacity, zoom, offsetX = 0, offsetY = 0 } = state.bgImage;
    if (dataUrl) {
        if (bgImg.src !== dataUrl) bgImg.src = dataUrl;
        bgImg.style.display = 'block';
    } else {
        bgImg.style.display = 'none';
    }
    bgImg.style.opacity   = opacity;
    bgImg.style.transform = `translate(${offsetX}%, ${offsetY}%) scale(${zoom})`;

    const frame = document.getElementById('crop-frame');
    if (!frame) return;
    const { color, opacity: cfOpacity } = state.cropFrame;
    const r = parseInt(color.slice(1, 3), 16);
    const g = parseInt(color.slice(3, 5), 16);
    const b = parseInt(color.slice(5, 7), 16);
    frame.style.borderColor  = `rgba(${r},${g},${b},${cfOpacity})`;
    frame.style.outlineColor = `rgba(0,0,0,${Math.min(1, cfOpacity * 0.65)})`;
});

// Separate from the manual tracing overlay. This image is transient, sits
// below WebGL, and never enters pose history, the scene JSON or the maps.
let plate = null;
async function setBackground(url) {
    if (!url && plate) {
        plate.remove();
        plate = null;
        canvas.style.position = canvas.style.left = canvas.style.top = '';
        renderer.markDirty();
        return true;
    }
    if (typeof url !== 'string' || !url.startsWith('blob:' + location.origin + '/'))
        throw new Error('Invalid background source');
    const img = new Image();
    img.id = 'input-background';
    img.style.cssText = 'position:absolute;object-fit:contain;pointer-events:none';
    img.src = url;
    await img.decode();
    plate?.remove();
    plate = img;
    canvas.before(plate);
    canvas.style.position = 'absolute';
    renderer.markDirty();
    return { width: img.naturalWidth, height: img.naturalHeight };
}

// ── ComfyUI mode ───────────────────────────────────────────────────────────────
if (mode === 'comfyui') {
    // Bridge first — the node depends on it; nothing below may block its creation.
    new ComfyuiBridge(editor, renderer, setBackground);
    const statusBar = document.getElementById('status-bar');
    const statusEl  = document.getElementById('status');
    if (statusBar) statusBar.style.display = 'block';

    const btnSave = document.getElementById('btn-save');
    if (btnSave) {
        btnSave.style.display = 'inline-block';
        btnSave.addEventListener('click', () => {
            if (btnSave.disabled) return;
            btnSave.disabled = true;
            btnSave.textContent = 'Saving…';
            btnSave.classList.add('saving');
            if (statusEl) statusEl.textContent = 'Uploading…';
            window.parent.postMessage(
                { cmd: 'mannequin', type: 'event', method: 'UserSaved' },
                window.location.origin
            );
            setTimeout(() => {
                btnSave.disabled = false;
                btnSave.textContent = 'Close & Save';
                btnSave.classList.remove('saving');
                if (statusEl && statusEl.textContent === 'Uploading…') statusEl.textContent = 'Ready';
            }, 30000);
        });
    }
}

// ── Standalone mode ────────────────────────────────────────────────────────────
if (mode === 'standalone') {
    const exportBar = document.getElementById('export-bar');
    if (exportBar) exportBar.style.display = 'flex';

    // Show GitHub link (hidden in ComfyUI embedded mode)
    const btnGithub = document.getElementById('btn-github');
    if (btnGithub) btnGithub.style.display = 'inline-block';

    function download(dataUrl, name) {
        const a = document.createElement('a');
        a.href = dataUrl; a.download = name; a.click();
    }
    function withFeedback(btn, fn) {
        if (!btn) return;
        btn.addEventListener('click', async () => {
            if (btn.disabled) return;
            btn.disabled = true;
            const orig = btn.textContent;
            btn.textContent = '…';
            try { fn(); } finally {
                btn.disabled = false;
                btn.textContent = orig;
            }
        });
    }
    withFeedback(document.getElementById('btn-dl-pose'),  () => { const { pose }  = renderer.captureImages(); download(pose,  'pose.png');  });
    withFeedback(document.getElementById('btn-dl-depth'), () => { const { depth } = renderer.captureImages(); download(depth, 'depth.png'); });
    withFeedback(document.getElementById('btn-dl-canny'), () => { const { canny } = renderer.captureImages(); download(canny, 'canny.png'); });
    withFeedback(document.getElementById('btn-dl-hands'), () => { const { hands } = renderer.captureImages(); download(hands, 'hands.png'); });
}

// ── Crop frame ─────────────────────────────────────────────────────────────────
const CROP_PAD_TOP    = 0.04;
const CROP_PAD_BOTTOM = 0.09;
const CROP_PAD_SIDE   = 0.04;

const cropFrame  = document.getElementById('crop-frame');
const canvasWrap = document.getElementById('canvas-wrap');   // cached once, guarded below
function updateCropFrame() {
    if (!cropFrame || !canvasWrap) return;
    const cW = canvasWrap.clientWidth, cH = canvasWrap.clientHeight;
    const oW = renderer.outputWidth, oH = renderer.outputHeight;
    if (!cW || !cH || !oW || !oH) { cropFrame.style.display = 'none'; return; }

    const safeW  = cW * (1 - 2 * CROP_PAD_SIDE);
    const safeH  = cH * (1 - CROP_PAD_TOP - CROP_PAD_BOTTOM);
    const safeX0 = cW * CROP_PAD_SIDE;
    const safeY0 = cH * CROP_PAD_TOP;

    const safeAR   = safeW / safeH;
    const outputAR = oW / oH;
    let fW, fH;
    if (outputAR < safeAR) {
        fH = safeH; fW = safeH * outputAR;
    } else {
        fW = safeW; fH = safeW / outputAR;
    }

    const fX = Math.round(safeX0 + (safeW - fW) / 2);
    const fY = Math.round(safeY0 + (safeH - fH) / 2);

    cropFrame.style.display = 'block';
    cropFrame.style.left   = fX + 'px';
    cropFrame.style.top    = fY + 'px';
    cropFrame.style.width  = Math.round(fW) + 'px';
    cropFrame.style.height = Math.round(fH) + 'px';
    if (plate) {
        plate.style.left = canvas.style.left = cropFrame.style.left;
        plate.style.top = canvas.style.top = cropFrame.style.top;
        plate.style.width = cropFrame.style.width;
        plate.style.height = cropFrame.style.height;
    }
}

if (canvasWrap) new ResizeObserver(() => renderer.markDirty()).observe(canvasWrap);

// ── Render loop ────────────────────────────────────────────────────────────────
function loop() {
    requestAnimationFrame(loop);
    stage.settle();
    editor.update();
    if (renderer._dirty && canvasWrap) {
        updateCropFrame();
        // Keep the viewport, ray casting and capture camera on the same
        // aspect ratio when placing actors over an input image.
        const viewport = plate ? cropFrame : canvasWrap;
        if (viewport.offsetWidth && viewport.offsetHeight)
            renderer.render(viewport.offsetWidth, viewport.offsetHeight, !!plate);
    }
}
loop();
