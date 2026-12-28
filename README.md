# ComfyUI AnimeMannequin

A custom node for ComfyUI that lets you pose a stylized 3D humanoid mannequin and export **pose**, **depth**, and **canny** control images — ready to feed into ControlNet pipelines.

> **▶ Try it live (one-page editor):** https://lordtaylor.github.io/ComfyUI-AnimeMannequin/

> **Full documentation, bone naming reference, and bust parameter guide → [Wiki](https://github.com/LordTaylor/ComfyUI-AnimeMannequin/wiki)**

---

## Features

- Interactive 3D pose editor — click any joint and drag to rotate
- Female / Male stylized GLB models
- Exports: OpenPose skeleton · depth map · Canny edges
- Proportions panel — head, bust, waist, hips, legs, arms sliders
- Bust config panel — fine-grained breast positioning and rotation
- Pose library — save and recall custom poses
- Mirror pose (L→R / R→L)
- Random pose generator (safe / wild mode)
- Overlays panel — load a reference PNG as semi-transparent background
- Custom GLB model support — drop in your own compatible humanoid
- Full undo / redo

---

## Installation

### Via ComfyUI Manager (recommended)

Search for **AnimeMannequin** in the Custom Nodes section.

### Manual

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/LordTaylor/ComfyUI-AnimeMannequin.git
```

No Python dependencies beyond what ComfyUI already provides.

---

## Quick start

1. Add the **AnimeMannequin** node to your workflow
2. Connect `width` and `height` inputs (or set them directly on the node)
3. Click **Open Mannequin Editor**
4. Pose the model, then click **Close & Save**
5. The node outputs `pose_image`, `depth_image`, `canny_image`, `openpose_image` — connect to ControlNet

### Place a mannequin on a background

Connect **Load Image → background** and open the editor. For an image produced by another node, run the workflow first and reopen the editor. You see the first frame from the last run. Run again after changing the source or reopening a saved workflow.

**Match image size** fits the frame to the picture by default (multiples of 16, 64–2048 px). Turn it off to keep your own dimensions. Linked width or height takes priority. **Get Image Size** from the same picture works immediately. For computed dimensions run the workflow and reopen the editor. **Close & Save** applies the size. Escape cancels the edit.

The picture stays behind the actors in the editor. It is never baked into the four control maps. Leave the input disconnected for the original editor.

---

## Custom models

Click **Model ⬆** in the editor toolbar to load your own `.glb` file.  
The model must use a compatible humanoid bone naming convention.

> Bone naming reference and compatibility guide → [Wiki: Custom Models](https://github.com/LordTaylor/ComfyUI-AnimeMannequin/wiki/Custom-Models)

---

## Development

```bash
npm install
npx vitest run      # JS unit tests (207 tests)
pytest              # Python tests
bash deploy.sh      # deploy to local ComfyUI instance
```

---

## License

MIT

## MOSS depth workflow

1. Set Anime Mannequin to 720 × 1280, open the editor, pose and use **Close & Save**.
2. Connect its depth output to **Mannequin Depth Guide (MOSS)**. Wire the guide's width and height to EmptyFlux2LatentImage and depth to MOSSImageControl's depth_map. Preview the depth output to check framing.
3. Load the MOSS color/depth control adapter with LoraLoaderModelOnly on the MOSS SFT model alongside your style LoRAs. Connect both conditioning outputs from MOSSImageControl to the sampler. Start with strength 1 and end_percent 0.8.

The guide rejects uniform maps and sizes that are not multiples of 16. Each editor save gets separate PNG files in ComfyUI input. Keep these files with your workflow, or reopen the editor and save again after moving it. Previous saves remain on disk. For API workflows, a nonempty scene input takes precedence over uploaded maps. Leave it empty for editor captures.

For server-side scene rendering install Node.js and run `npm ci --omit=dev` in the plugin directory to install canvas.

## Two actors on one stage

- **+ B** adds a second rig. Select **A** or **B** before editing joints, gender, props, position, depth, turn or size. The camera and output frame are shared. Custom GLB files are session-only. Reopening a saved scene uses the built-in fallback model for those slots. Use **− B** to remove B.
- **Duel** replaces both poses and positions with a jab and a guard, resets the camera and clears pose histories. Use **Previous scene** to swap back after Duel or loading a full scene. This backup is in memory only. Save in **Poses** for longer-term storage. The combat section also has a front kick.
- **Plant feet** lowers the rig to the floor and pins both ankles with two-bone IK. Targets beyond leg reach are clamped. Moving the whole actor repositions the anchors. Unlock before posing a kick.
- **Fit photo** estimates torso and limb directions from one or two people. A single detection applies to the selected actor. Two detections map left to A and right to B. Use full-body photos and adjust overlap, distance, hands and feet manually. Inference runs in the browser. Install the optional local MediaPipe runtime and model with Node 22, `npm ci --omit=dev` and `node scripts/install-photo.mjs` from the plugin directory. The script downloads the Google Pose Landmarker Lite model and checks its SHA-256. These files stay outside Git.
- Use **Close & Save** to bake both actors into the PNG maps for ComfyUI. The node stores the editable scene with the workflow. Reopen and save again after changing aspect ratio or moving to a server without the PNGs. The separate headless JSON renderer supports one actor only. For API generation use the saved PNG inputs with an empty scene field.
