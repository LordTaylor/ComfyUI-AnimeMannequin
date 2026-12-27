import * as THREE from '../lib/three.module.js';

// MediaPipe's world axes are right, down, away from the viewer.
export function fitPose(actor, points) {
    if (!points || ![11,12,23,24].every(i => points[i]?.visibility >= 0.45))
        throw new Error('Show both shoulders and hips in the photo.');
    const at = i => new THREE.Vector3(points[i].x,-points[i].y,-points[i].z);
    const mid = i => at(i).lerp(at(i+1),0.5);
    const result = {};
    const saved = new Map([...actor.bones].map(([n,b]) => [n,b.quaternion.clone()]));
    function aim(name, child, direction) {
        const b = actor.bones.get(name);
        const axis = actor.bones.get(child).position.clone().normalize();
        const inverse = b.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
        if (direction.lengthSq() < 1e-8 || !axis.lengthSq()) return;
        b.quaternion.setFromUnitVectors(axis,direction.normalize().applyQuaternion(inverse));
    }
    try {
        const up = mid(11).sub(mid(23)).normalize();
        const across = at(11).sub(at(12)).normalize();
        const front = across.clone().cross(up).normalize();
        if (front.lengthSq() < 0.5) throw new Error('Try a clearer view of the torso.');
        const basis = new THREE.Matrix4().makeBasis(up.clone().cross(front),up,front);
        const torso = actor.bones.get('torso');
        torso.quaternion.copy(torso.parent.getWorldQuaternion(new THREE.Quaternion()).invert())
            .multiply(new THREE.Quaternion().setFromRotationMatrix(basis));
        for (const n of ['spine','chest','pelvis','neck','head']) actor.bones.get(n).quaternion.identity();
        for (const [side,i] of [['L',0],['R',1]]) {
            for (const [bone,child,j] of [['upper_arm','forearm',11],['forearm','hand',13],
                ['thigh','shin',23],['shin','foot',25]]) {
                if (points[j+i].visibility < .35 || points[j+i+2].visibility < .35) continue;
                aim(bone+'_'+side,child+'_'+side,at(j+i+2).sub(at(j+i)));
            }
        }
        for (const [n,b] of actor.bones) result[n] = {rotation:b.quaternion.toArray()};
    } finally {
        for (const [n,b] of actor.bones) b.quaternion.copy(saved.get(n));
    }
    return {bones:result};
}

let detector;
export async function detect(file) {
    if (!detector) {
        const base = new URL('../photo-model/',import.meta.url);
        const {FilesetResolver,PoseLandmarker} = await import(new URL('vision_bundle.mjs',base).href);
        const files = await FilesetResolver.forVisionTasks(new URL('wasm',base).href);
        detector = await PoseLandmarker.createFromOptions(files,{
            baseOptions:{modelAssetPath:new URL('pose.task',base).href}, numPoses:2,
        });
    }
    const bitmap = await createImageBitmap(file);
    try {
        const {worldLandmarks,landmarks} = detector.detect(bitmap);
        if (!landmarks.length) throw new Error('No pose detected. Try a full-body photo.');
        return worldLandmarks.map((pose,i)=>({pose,x:(landmarks[i][23].x+landmarks[i][24].x)/2}))
            .sort((a,b)=>a.x-b.x);
    } finally { bitmap.close(); }
}
