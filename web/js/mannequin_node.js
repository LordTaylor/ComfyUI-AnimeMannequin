import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";

const EXT_NAME   = "AnimeMannequin";
const NODE_NAME  = "AnimeMannequinNode";
const EDITOR_URL = "/mannequin_editor/index.html";

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Keep generated frames local to the node and link that produced them.
const backgrounds = new WeakMap();

function inputLink(node, name) {
    const input = node.inputs?.find(i => i.name === name);
    return input?.link == null ? null : node.graph?.links?.[input.link];
}

function resolveNodeSize(node, image = null) {
    const background = inputLink(node, "background");
    const last = backgrounds.get(node);
    let unresolved = false;
    function dimension(name, fallback) {
        const link = inputLink(node, name);
        const value = node.widgets?.find(w => w.name === name)?.value ?? fallback;
        if (!link) return value;
        const src = node.graph.getNodeById(link.origin_id);
        if (!background || src?.type === "PrimitiveInt" || src?.type === "PrimitiveNode") {
            const number = src?.widgets?.find(w => typeof w.value === "number");
            if (number) return number.value;
        }
        // Get Image Size may feed both inputs. Follow its actual output slot.
        if (image && src?.type === "GetImageSize") {
            const from = inputLink(src, "image");
            if (from && from.origin_id === background.origin_id && from.origin_slot === background.origin_slot) {
                if (link.origin_slot === 0) return image.width;
                if (link.origin_slot === 1) return image.height;
            }
        }
        if (background && last?.link === background.id && last.links[name] === link.id)
            return last[name];
        if (background) unresolved = true;
        return value;
    }
    const w = dimension("width", 768);
    const h = dimension("height", 1024);
    const g = node.widgets?.find(w => w.name === "gender")?.value ?? "F";
    return { w, h, g, unresolved };
}

function backgroundFile(node, link) {
    const source = node.graph.getNodeById(link.origin_id);
    if (source?.type === "LoadImage") {
        const value = source.widgets?.find(w => w.name === "image")?.value;
        if (typeof value !== "string" || !value) return null;
        const path = value.replaceAll("\\", "/").split("/");
        return { filename: path.pop(), subfolder: path.join("/"), type: "input" };
    }
    const last = backgrounds.get(node);
    return last?.link === link.id ? last.image : null;
}

async function showBackground(win, file) {
    const params = new URLSearchParams(file);
    const response = await api.fetchApi("/view?" + params, { cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Cannot load background");
    const url = URL.createObjectURL(await response.blob());
    try {
        return await invoke(win, "SetBackground", [url], 10000);
    } finally {
        URL.revokeObjectURL(url);
    }
}

// postMessage invoke with requestId (matches comfyui-bridge.js protocol)
let _reqCounter = 0;
function invoke(iframeWin, method, payload = [], timeoutMs = 5000) {
    const requestId = `node-${Date.now()}-${++_reqCounter}`;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            window.removeEventListener("message", handler);
            reject(new Error(`Timeout: ${method}`));
        }, timeoutMs);
        function handler(e) {
            if (e.origin !== window.location.origin || e.source !== iframeWin) return;
            const d = e.data;
            if (d?.cmd === "mannequin" && d?.requestId === requestId) {
                window.removeEventListener("message", handler);
                clearTimeout(timer);
                if (d.type === "error") reject(new Error(d.error?.message ?? String(d.error)));
                else resolve(d.payload);
            }
        }
        window.addEventListener("message", handler);
        iframeWin.postMessage({ cmd: "mannequin", requestId, method, type: "call", payload }, window.location.origin);
    });
}

async function waitForEditorReady(iframeWin, retries = 40) {
    for (let i = 0; i < retries; i++) {
        try {
            const w = await invoke(iframeWin, "GetWidth", [], 1000);
            if (typeof w === "number" && w > 0) return true;
        } catch { /* not ready */ }
        await sleep(300);
    }
    return false;
}

async function applyOutputSize(iframeWin, w, h) {
    for (let i = 0; i < 8; i++) {
        try {
            const okW = await invoke(iframeWin, "OutputWidth",  [w], 800);
            const okH = await invoke(iframeWin, "OutputHeight", [h], 800);
            if (okW === true && okH === true) return true;
        } catch { /* retry */ }
        await sleep(200);
    }
    return false;
}

function dataUrlToBlob(dataUrl) {
    if (!dataUrl?.includes(",")) throw new Error("Invalid data URL");
    const [header, data] = dataUrl.split(",");
    const mime = header.match(/:(.*?);/)?.[1];
    if (!mime) throw new Error("Invalid mime in data URL");
    const bytes = atob(data);
    const arr = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
    return new Blob([arr], { type: mime });
}

async function uploadImage(dataUrl, filename) {
    const form = new FormData();
    form.append("image", dataUrlToBlob(dataUrl), filename);
    // Let ComfyUI allocate a new name when an older workflow uses this file.
    const resp = await api.fetchApi("/upload/image", { method: "POST", body: form });
    if (!resp.ok) throw new Error(`Upload failed: ${resp.status}`);
    const json = await resp.json();
    if (!json.name) throw new Error("Upload missing filename");
    return json.name;
}

function openMannequinModal(node) {
    const original = resolveNodeSize(node);
    let { w, h, g } = original;
    const link = inputLink(node, "background");
    const canResize = !node.inputs?.some(i => ["width", "height"].includes(i.name) && i.link != null);
    let match = null;
    const savedScene = node.widgets?.find(w => w.name === "scene")?.value?.trim()
        || node.properties?.mannequin_scene;

    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;z-index:10000;";

    const container = document.createElement("div");
    container.style.cssText = "width:90vw;height:90vh;display:flex;flex-direction:column;background:#1a1a1a;border-radius:8px;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,0.5);";

    const statusBar = document.createElement("div");
    statusBar.style.cssText = "padding:4px 16px;background:#111;color:#aaa;font-size:11px;flex-shrink:0;min-height:22px;";
    statusBar.textContent = "Loading editor...";
    const setStatus = (msg, color = "#aaa") => { statusBar.textContent = msg; statusBar.style.color = color; };

    // Build iframe URL
    let src = `${EDITOR_URL}?mode=comfyui&gender=${g}`;
    if (savedScene) src += `#scene=${encodeURIComponent(savedScene)}`;

    const iframe = document.createElement("iframe");
    // The editor disables its save button as soon as it posts UserSaved.
    // Wait for the background and size handshake before accepting that click.
    iframe.inert = true;
    iframe.src = src;
    iframe.style.cssText = "flex:1;border:none;width:100%;";

    container.appendChild(iframe);
    const footer = document.createElement("div");
    footer.style.cssText = "display:flex;align-items:center;background:#111";
    statusBar.style.flex = "1";
    footer.appendChild(statusBar);
    container.appendChild(footer);
    overlay.appendChild(container);
    document.body.appendChild(overlay);

    let closing = false;

    function cleanup() {
        window.removeEventListener("message", onMessage);
        window.removeEventListener("keydown", keyHandler);
        iframe.contentWindow?.removeEventListener("keydown", keyHandler);
    }

    // Listen for UserSaved event from editor
    async function onMessage(e) {
        if (e.origin !== window.location.origin || e.source !== iframe.contentWindow) return;
        const d = e.data;
        if (!d || d.cmd !== "mannequin") return;
        if (d.method !== "UserSaved") return;
        if (closing || iframe.inert) return;
        if (match) match.disabled = true;
        closing = true;
        console.log("[AnimeMannequin] UserSaved received, capturing…");

        try {
            setStatus("Capturing...", "#FFA500");
            if (!await applyOutputSize(iframe.contentWindow, w, h))
                throw new Error("Cannot set output size");
            const { images, scene } = await invoke(iframe.contentWindow, "CaptureSnapshot", [], 20000);
            const serialized = JSON.stringify(scene);

            // Group all maps from this save. crypto.randomUUID needs HTTPS on a LAN.
            const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
                b => b.toString(16).padStart(2, "0")).join("");
            const poseFile     = await uploadImage(images.pose,     `mannequin_${id}_pose.png`);
            const depthFile    = await uploadImage(images.depth,    `mannequin_${id}_depth.png`);
            const cannyFile    = images.canny    ? await uploadImage(images.canny,    `mannequin_${id}_canny.png`)    : "";
            const openposeFile = images.openpose ? await uploadImage(images.openpose, `mannequin_${id}_openpose.png`) : "";

            // Update node widgets
            const pw = node.widgets?.find(w => w.name === "pose_file");
            const dw = node.widgets?.find(w => w.name === "depth_file");
            const cw = node.widgets?.find(w => w.name === "canny_file");
            const ow = node.widgets?.find(w => w.name === "openpose_file");
            if (pw) pw.value = poseFile;
            if (dw) dw.value = depthFile;
            if (cw) cw.value = cannyFile;
            if (ow) ow.value = openposeFile;
            // A stale inline API scene would override the new PNGs.
            const inlineScene = node.widgets?.find(w => w.name === "scene");
            if (inlineScene) inlineScene.value = "";

            node.properties = node.properties || {};
            node.properties.mannequin_scene = serialized;
            if (match) {
                node.properties.matchBackground = match.checked;
                node.widgets.find(i => i.name === "width").value = w;
                node.widgets.find(i => i.name === "height").value = h;
            }

            // Update thumbnail
            if (node._thumbnailImg) node._thumbnailImg.src = images.pose;

            app.graph.setDirtyCanvas(true, true);
            setStatus("Saved to node", "#4CAF50");
            // Remove listener only on success — keeps it alive for retry on error
            cleanup();
            setTimeout(() => overlay.remove(), 600);
        } catch (err) {
            console.error("[AnimeMannequin] save error:", err);
            setStatus(`Error: ${err.message} — click Close & Save to retry`, "#f44");
            // Do NOT call cleanup() here — leave listener registered so user can retry
            closing = false;
            if (match) match.disabled = false;
        }
    }
    window.addEventListener("message", onMessage);

    async function updateSize() {
        iframe.inert = true;
        if (match) match.disabled = true;
        const sized = await applyOutputSize(iframe.contentWindow, w, h);
        setStatus(sized ? `Ready · ${w} × ${h} · pose then Close & Save` : "Check output size before saving",
            sized ? "#4CAF50" : "#FFA500");
        if (match) match.disabled = false;
        iframe.inert = false;
    }

    iframe.onload = async () => {
        const win = iframe.contentWindow;
        win.addEventListener("keydown", keyHandler);
        if (!await waitForEditorReady(win)) {
            setStatus("Editor failed to load", "#f44");
            return;
        }
        let warning = "";
        if (link) {
            const file = backgroundFile(node, link);
            if (!file) {
                warning = "Run the workflow once, then reopen the editor to see the background.";
            } else {
                try {
                    const image = await showBackground(win, file);
                    if (!canResize) {
                        const size = resolveNodeSize(node, image);
                        w = size.w;
                        h = size.h;
                        if (size.unresolved)
                            warning = "Run the workflow and reopen the editor to resolve the linked dimensions.";
                    } else {
                        const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
                        const fit = n => Math.max(64, Math.round(n * scale / 16) * 16);
                        const label = document.createElement("label");
                        label.style.cssText = "display:flex;align-items:center;gap:6px;color:#ddd;font-size:12px;padding:0 12px;cursor:pointer";
                        match = document.createElement("input");
                        match.type = "checkbox";
                        match.checked = node.properties?.matchBackground !== false;
                        label.append(match, "Match image size");
                        footer.appendChild(label);
                        const resize = () => {
                            w = match.checked ? fit(image.width) : original.w;
                            h = match.checked ? fit(image.height) : original.h;
                        };
                        resize();
                        match.onchange = () => { resize(); updateSize(); };
                    }
                } catch {
                    warning = "Background unavailable. Check the image or run again, then reopen the editor.";
                }
            }
        }
        if (!overlay.isConnected) return;
        await updateSize();
        if (warning) setStatus(warning, "#FFA500");
    };

    // ESC to cancel
    const keyHandler = e => {
        if (!closing && !e.defaultPrevented && e.key === "Escape") { cleanup(); overlay.remove(); }
    };
    window.addEventListener("keydown", keyHandler);
}

app.registerExtension({
    name: EXT_NAME,

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_NAME) return;

        const executed = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (output) {
            executed?.apply(this, arguments);
            const ref = output?.mannequin_background?.[0];
            const link = inputLink(this, "background");
            if (!ref || !link || (ref.links.background != null && ref.links.background !== link.id)) return;
            // Nested nodes have no top-level workflow entry. Remember their
            // local dimension links for this execution, never a global ID.
            const links = ref.links.background != null ? ref.links : {
                width: inputLink(this, "width")?.id,
                height: inputLink(this, "height")?.id,
            };
            backgrounds.set(this, { ...ref, links, link: link.id });
        };

        const orig = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            orig?.apply(this, arguments);

            // Open editor button
            const btn = document.createElement("button");
            btn.textContent = "Open Mannequin Editor";
            btn.style.cssText = [
                "margin:6px 8px 2px 8px",
                "padding:8px 12px", "background:#1565c0", "color:#fff",
                "border:none", "border-radius:6px", "cursor:pointer",
                "font-size:13px", "font-weight:bold", "display:block",
                "box-sizing:border-box",
            ].join(";");
            const self = this;
            btn.onclick = e => { e.stopPropagation(); openMannequinModal(self); };
            this.addDOMWidget("open_editor_btn", "btn", btn, {
                getValue() { return ""; }, setValue() {},
                computeSize(width) {
                    const nw = Math.max((width ?? self.size?.[0] ?? 256) - 16, 64);
                    btn.style.width = nw + "px";
                    return [0, 46];
                },
                serialize: false,
            });

            // Thumbnail preview — sized to match output aspect ratio (w × h widgets)
            const img = document.createElement("img");
            img.style.cssText = [
                "margin:2px 8px 4px 8px",
                "border-radius:4px", "display:block",
                "background:#111", "object-fit:contain",
                "box-sizing:border-box",
            ].join(";");
            img.alt = "No pose captured yet";
            this._thumbnailImg = img;
            const THUMB_H = 200;
            this.addDOMWidget("thumbnail", "thumbnail", img, {
                getValue() { return ""; }, setValue() {},
                // Fixed height — node size stays stable when width/height widgets change
                computeSize(width) {
                    const nw = Math.max((width ?? self.size?.[0] ?? 256) - 16, 64);
                    img.style.width  = nw + "px";
                    img.style.height = THUMB_H + "px";
                    return [0, THUMB_H + 6];  // +6 for top/bottom margin
                },
                serialize: false,
            });

            // Make file widgets read-only
            setTimeout(() => {
                for (const w of this.widgets ?? []) {
                    if (["pose_file", "depth_file", "canny_file", "openpose_file"].includes(w.name)) w.disabled = true;
                }
            }, 100);

            // When the node itself is resized, update explicit pixel widths on DOM widgets.
            // Without this, btn and img stay at the width from the last computeSize() call.
            this.onResize = function (size) {
                const nw = Math.max((size?.[0] ?? 256) - 16, 64);
                btn.style.width  = nw + "px";
                img.style.width  = nw + "px";
                img.style.height = THUMB_H + "px";
            };

            // Force LiteGraph to recalculate node height after all widgets are added.
            // Without this the node is too short and the thumbnail overflows the bottom edge.
            queueMicrotask(() => {
                try { self.setSize(self.computeSize()); } catch { /* ignore */ }
                app.graph?.setDirtyCanvas(true, true);
            });
        };
    },
});
