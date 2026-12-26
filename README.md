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
