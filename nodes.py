import base64
import json
import os
import shutil
import subprocess
import tempfile
from typing import Optional

import folder_paths
import numpy as np
from PIL import Image

from .image_processing import load_image, image_to_tensor

try:
    from .glb_renderer import render_glb_depth
    _GLB_RENDERER_OK = True
except Exception:
    _GLB_RENDERER_OK = False


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _find_node() -> Optional[str]:
    """Return path to node executable, or None if not found."""
    return shutil.which("node")


def _render_from_scene(scene_json: str, width: int, height: int) -> Optional[dict]:
    """
    Render mannequin from scene JSON using headless_render.js.
    Returns dict {pose, depth, canny, openpose} with data-URLs, or None on failure.
    Output is written to a temp file to avoid pipe-buffer truncation on large images.
    """
    node_exe = _find_node()
    if not node_exe:
        return None

    plugin_dir  = os.path.dirname(os.path.abspath(__file__))
    script_path = os.path.join(plugin_dir, "static", "headless_render.js")
    if not os.path.isfile(script_path):
        return None

    scene_b64 = base64.b64encode(scene_json.encode()).decode()
    out_fd, out_path = tempfile.mkstemp(suffix=".json", prefix="mannequin_render_")
    os.close(out_fd)
    try:
        result = subprocess.run(
            [node_exe, script_path, str(width), str(height), scene_b64, out_path],
            capture_output=True, text=True, timeout=60,
            cwd=os.path.join(plugin_dir, "static"),
        )
        if result.returncode != 0:
            print(f"[AnimeMannequin] headless_render error: {result.stderr[:500]}")
            return None
        with open(out_path, "r") as f:
            return json.load(f)
    except Exception as e:
        print(f"[AnimeMannequin] headless_render exception: {e}")
        return None
    finally:
        try:
            os.unlink(out_path)
        except OSError:
            pass


def _dataurl_to_array(data_url: str, width: int, height: int) -> np.ndarray:
    """Decode a PNG data-URL to float32 HxWx3 array, resized to (width, height)."""
    header, b64 = data_url.split(",", 1)
    raw = base64.b64decode(b64)
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
            f.write(raw)
            tmp_path = f.name
        arr = load_image(tmp_path, width, height)
    finally:
        if tmp_path is not None:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    return arr


# ---------------------------------------------------------------------------
# Node
# ---------------------------------------------------------------------------

class AnimeMannequinNode:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "width":  ("INT", {"default": 768, "min": 64, "max": 2048, "step": 16}),
                "height": ("INT", {"default": 1024, "min": 64, "max": 2048, "step": 16}),
                "gender": (["F", "M"],),
            },
            "optional": {
                "scene":         ("STRING", {"default": ""}),
                "pose_file":     ("STRING", {"default": ""}),
                "depth_file":    ("STRING", {"default": ""}),
                "canny_file":    ("STRING", {"default": ""}),
                "openpose_file": ("STRING", {"default": ""}),
                "background": ("IMAGE", {"tooltip": "Reference behind the actors in the editor only. Run once for generated images."}),
            },
            "hidden": {"unique_id": "UNIQUE_ID", "prompt": "PROMPT", "extra_pnginfo": "EXTRA_PNGINFO"},
        }

    RETURN_TYPES  = ("IMAGE", "IMAGE", "IMAGE", "IMAGE")
    RETURN_NAMES  = ("pose", "depth", "canny", "openpose")
    FUNCTION      = "get_outputs"
    CATEGORY      = "AnimeMannequin"
    OUTPUT_NODE   = True

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # NaN forces ComfyUI to re-execute on every queue run (no caching).
        return float("nan")

    @staticmethod
    def _safe_join(base: str, filename: str) -> str:
        if not filename:
            return ""
        real = os.path.realpath(os.path.join(base, filename))
        if not real.startswith(base + os.sep):
            return ""  # silently reject path traversal attempts
        return real

    def get_outputs(
        self,
        width: int,
        height: int,
        gender: str = "F",
        scene: str = "",
        pose_file: str = "",
        depth_file: str = "",
        canny_file: str = "",
        openpose_file: str = "",
        background=None,
        unique_id=None,
        prompt=None,
        extra_pnginfo=None,
    ):
        outputs = self._maps(width, height, gender, scene, pose_file, depth_file, canny_file, openpose_file)
        if background is None or not prompt:
            return outputs

        # Prompt IDs can differ from visible node IDs (reroutes, bypassed
        # nodes, subgraphs). Echo the UI link when available to reject late
        # results if the editor was rewired during execution.
        workflow = (extra_pnginfo or {}).get("workflow") or {}
        ui_node = next((n for n in workflow.get("nodes", []) if str(n["id"]) == str(unique_id)), {})
        links = {i["name"]: i.get("link") for i in ui_node.get("inputs", []) if i.get("link") is not None}
        link = prompt.get(str(unique_id), {}).get("inputs", {}).get("background")
        source = prompt.get(str(link[0]), {}) if isinstance(link, (tuple, list)) and link else {}
        filename = source.get("inputs", {}).get("image")
        if source.get("class_type") == "LoadImage" and isinstance(filename, str):
            # Reuse the input file, including for a bypassed chain.
            folder, name = os.path.split(filename)
            image = {"filename": name, "subfolder": folder, "type": "input"}
        else:
            from nodes import PreviewImage

            saved = PreviewImage().save_images(background[:1], filename_prefix="Mannequin/Background")
            image = saved["ui"]["images"][0]
        preview = {"links": links, "image": image, "width": width, "height": height}
        return {"ui": {"mannequin_background": [preview]}, "result": outputs}

    def _maps(self, width, height, gender, scene, pose_file, depth_file, canny_file, openpose_file):
        # ── Path 1: scene JSON provided → server-side render ────────────────
        if scene.strip():
            scene_obj = None
            # Patch gender into scene JSON if not already set
            try:
                scene_obj = json.loads(scene)
                if not scene_obj.get("gender"):
                    scene_obj["gender"] = gender
                scene_str = json.dumps(scene_obj)
            except Exception:
                scene_str = scene

            if isinstance(scene_obj, dict) and scene_obj.get("partner"):
                raise ValueError("For two actors, open Mannequin Editor and use Close & Save to capture both rigs.")
            rendered = _render_from_scene(scene_str, width, height)
            if rendered:
                # headless_render.js uses FK convention: R arm at +X → right side of image
                # (character viewed from behind).  The GLB renderer faces the camera
                # (R arm on the LEFT).  Flip headless outputs horizontally when used as
                # a fallback so they match the GLB front-facing convention.
                def _flip_h(arr: np.ndarray) -> np.ndarray:
                    return np.ascontiguousarray(arr[:, ::-1, :])

                # Single source of truth: the GLB renderer produces pose, depth, canny
                # AND openpose from the SAME posed joints + same camera.
                #   pose     = shaded clay render of the model (editor-style screenshot)
                #   openpose = clean OpenPose skeleton (the ControlNet input)
                # Both overlay depth exactly — no second (FK) generator, no drift.
                pose = depth = canny = openpose = None
                if _GLB_RENDERER_OK:
                    # Wrap the whole GLB path: any failure inside (malformed bone data,
                    # trimesh/pyrender errors, degenerate mesh) must degrade to the
                    # headless fallback below — never crash the node.
                    try:
                        bone_transforms = rendered.get("bones")
                        glb_result = render_glb_depth(scene_str, width, height, bone_transforms)
                    except Exception as e:
                        print(f"[AnimeMannequin] GLB render failed, falling back: {e}")
                        glb_result = None
                    if glb_result is not None:
                        pose_arr, depth_arr, canny_arr, openpose_arr = glb_result
                        pose  = image_to_tensor(pose_arr)
                        depth = image_to_tensor(depth_arr)
                        canny = image_to_tensor(canny_arr)
                        if openpose_arr is not None:
                            openpose = image_to_tensor(openpose_arr)

                # Fallbacks (GLB unavailable / failed) — flipped headless outputs.
                # The subprocess JSON is external: a missing/garbled key must yield a
                # black frame, not a KeyError/ValueError that crashes this fallback path.
                def _safe_headless(key: str) -> np.ndarray:
                    url = rendered.get(key)
                    if not isinstance(url, str) or "," not in url:
                        return np.zeros((height, width, 3), dtype=np.float32)
                    try:
                        return _flip_h(_dataurl_to_array(url, width, height))
                    except Exception:
                        return np.zeros((height, width, 3), dtype=np.float32)

                if depth is None:
                    depth = image_to_tensor(_safe_headless("depth"))
                if canny is None:
                    canny = image_to_tensor(_safe_headless("canny"))
                if pose is None:
                    pose = image_to_tensor(_safe_headless("pose"))
                if openpose is None:
                    openpose = image_to_tensor(_safe_headless("openpose"))

                return (pose, depth, canny, openpose)
            # Rendering failed — fall through to file-based path

        # ── Path 2: pre-uploaded PNG files (saved by the editor) ─────────────
        input_dir     = os.path.realpath(folder_paths.get_input_directory())
        pose_path     = self._safe_join(input_dir, pose_file)
        depth_path    = self._safe_join(input_dir, depth_file)
        canny_path    = self._safe_join(input_dir, canny_file)
        openpose_path = self._safe_join(input_dir, openpose_file)

        def _load_or_blank(path: str) -> np.ndarray:
            if path and os.path.isfile(path):
                return load_image(path, width, height)
            return np.zeros((height, width, 3), dtype=np.float32)

        pose     = image_to_tensor(_load_or_blank(pose_path))
        depth    = image_to_tensor(_load_or_blank(depth_path))
        canny    = image_to_tensor(_load_or_blank(canny_path))
        openpose = image_to_tensor(_load_or_blank(openpose_path))
        return (pose, depth, canny, openpose)


class MannequinDepthGuide:
    """Keep control and latent dimensions in sync, even after a pose change."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"depth": ("IMAGE",)}}

    RETURN_TYPES = ("IMAGE", "INT", "INT")
    RETURN_NAMES = ("depth", "width", "height")
    CATEGORY = "image/mannequin"
    FUNCTION = "prepare"

    def prepare(self, depth):
        _, height, width, _ = depth.shape
        if width % 16 or height % 16:
            raise ValueError("MOSS requires width and height divisible by 16.")
        for frame in depth:
            if not (frame.max() > frame.min()):
                raise ValueError("Empty depth map. Open Mannequin Editor and use Close & Save.")
        return depth, width, height


NODE_CLASS_MAPPINGS = {
    "MannequinDepthGuide": MannequinDepthGuide,
    "AnimeMannequinNode": AnimeMannequinNode,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "MannequinDepthGuide": "Mannequin Depth Guide (MOSS)",
    "AnimeMannequinNode": "Anime Mannequin",
}
