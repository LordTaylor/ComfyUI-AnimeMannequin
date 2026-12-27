import * as THREE from '../lib/three.module.js';
import { buildPresetPose } from './finger-presets.js';
import { defaultScene } from './mannequin-model.js';
import { BUST_DEFAULTS } from './mannequin-renderer.js';
import { IKController } from './ik-controller.js';
import { CommandHistory } from './commands.js';
import { presetById, presetToPose } from './pose-presets.js';

// Only rig data moves between slots. WebGL, camera and the selection tools stay shared.
const fields = ['_bones', '_segments', '_props', '_gender', '_mannequinRoot',
    '_skeletonLines', '_skeletonCylinders', '_proportions', '_bustCfg', 'pins'];

function poseOf(actor) {
    return Object.fromEntries([...actor.bones].map(([name, b]) => {
        const {x,y,z,w} = b.quaternion;
        return [name, {x,y,z,w}];
    }));
}

function describe(actor) {
    const root = actor.mannequinRoot;
    return { ...actor.getSceneData(), props: actor.savedProps ?? actor._store?.getState().props ?? [],
        position: root.position.toArray(), yaw: root.rotation.y, size: root.scale.x,
        bustCfg: {...actor._bustCfg}, planted: !!actor.pins };
}

function place(actor, data) {
    const root = actor.mannequinRoot;
    root.position.fromArray(data.position ?? [0,0,0]);
    root.rotation.y = data.yaw ?? 0;
    root.scale.setScalar(data.size ?? 1);
    actor.pins = data.planted ? pinFeet(actor) : null;
}

export function pinFeet(actor) {
    const ik = new IKController({bones:actor.bones});
    return ['L','R'].map(side => {
        const foot = actor.bones.get('foot_' + side);
        return { side, target:foot.getWorldPosition(new THREE.Vector3()),
            orientation:foot.getWorldQuaternion(new THREE.Quaternion()),
            pole:ik.currentPole('leg_' + side) };
    });
}

export function solveFeet(actor, ik) {
    for (const {side, target, orientation, pole} of actor.pins ?? []) {
        const foot = actor.bones.get('foot_' + side);
        ik.solve('leg_' + side, target, pole);
        foot.quaternion.copy(foot.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(orientation));
    }
}

function footHeights(actor) {
    actor.mannequinRoot.updateWorldMatrix(true,true);
    return ['L','R'].map(side => {
        const box = new THREE.Box3();
        actor.bones.get('foot_' + side).traverse(mesh => {
            if (mesh.isMesh && !mesh.userData.isJoint && !mesh.userData.isHitTarget)
                box.expandByObject(mesh, true);
        });
        return box.isEmpty() ? 0 : box.min.y;
    });
}

export function plant(actor) {
    const heights = footHeights(actor);
    const pins = pinFeet(actor);
    // Lower the hips so the higher ankle can reach the ground without stretching.
    actor.mannequinRoot.position.y -= Math.max(...heights);
    pins.forEach((pin,i) => { pin.target.y -= heights[i]; });
    actor.pins = pins;
    actor.markDirty();
}

export function ground(actor) {
    const root = actor.mannequinRoot;
    root.position.y -= Math.min(...footHeights(actor));
    actor.markDirty();
}

export class Stage {
    constructor(editor, renderer, store, realizeProps) {
        this.editor = editor;
        this.r = renderer;
        this.store = store;
        this.realizeProps = realizeProps;
        this.fallbackGender = editor.gender === 'M' ? 'M' : 'F';
        this.active = 'A';
        this.pending = Promise.resolve();
        this.previous = null;
        editor.stage = this;
    }

    snapshot() {
        this.settle();
        const a = describe(this.r);
        if (!this.r.partner) return a;
        const b = describe(this.r.partner);
        return this.active === 'A' ? {...a, partner:b} : {...b, partner:a};
    }

    settle() {
        if (this.r.pins && this.r._dirty && this.r.bones.has('foot_L') && this.r.bones.has('foot_R')) {
            solveFeet(this.r, this.editor._ikController);
            // Avoid replaying prop transforms while a translation gizmo is dragging.
            const previous = this.store.getState().pose;
            const pose = poseOf(this.r);
            if (Object.entries(pose).some(([name,q]) => !previous[name] ||
                ['x','y','z','w'].some(k => Math.abs(q[k]-previous[name][k]) > 1e-6))) {
                this.store.setState({pose});
            }
        }
    }

    sync(data) {
        this.store.setState({gender:this.r._gender, pose:poseOf(this.r),
            proportions:this.r.proportions, bustCfg:this.r._bustCfg, props:data.props ?? []});
        this.r._applyJointColorModeInternal(this.r._jointColorMode);
        this.r.markDirty();
    }

    setGender(gender) {
        return this.enqueue(async () => {
            await this.editor.setGender(gender);
            this.sync(this.store.getState());
            await this.realizeProps();
            this.refresh?.();
        });
    }

    model(gender) {
        return ['F','M'].includes(gender) ? gender : this.fallbackGender;
    }

    // Library, iframe bridge and toolbar all share this queue.
    enqueue(action) {
        const job = this.pending.then(action);
        this.pending = job.catch(() => {});
        return job;
    }

    restore(data, {confirmRemoval = false} = {}) {
        return this.enqueue(async () => {
            if (confirmRemoval && this.r.partner && !data.partner &&
                !window.confirm('Replace both actors with this solo scene?')) return;
            if (this.r.bones.size) this.previous = this.snapshot();
            await this.load(data);
        });
    }

    async load(data) {
        if (this.r.partner) this.remove();
        await this.editor.buildMannequin(this.model(data.gender), data);
        this.r._bustCfg = {...BUST_DEFAULTS, ...data.bustCfg};
        this.sync(data);
        place(this.r, data);
        await this.realizeProps();
        if (data.partner) await this.add(data.partner);
        this.refresh?.();
    }

    async add(data) {
        const r = this.r;
        if (r.partner) return;
        const scene = data ?? defaultScene(r._gender === 'F' ? 'M' : 'F');
        // A second rig shares the existing renderer's scene without a second GL context.
        const other = Object.assign(Object.create(Object.getPrototypeOf(r)), {
            _scene:r.scene, _camera:r.camera, _mannequinRoot:new THREE.Group(),
            _bones:new Map(), _segments:new Map(), _props:new Map(),
            _jointColorMode:r._jointColorMode, _proportions:scene.proportions,
            _bustCfg:{...BUST_DEFAULTS,...scene.bustCfg}, savedProps:scene.props ?? [],
            history:new CommandHistory(20),
        });
        await other.buildMannequin(this.model(scene.gender), {...scene,camera:null});
        r.scene.add(other.mannequinRoot);
        r.partner = other;
        if (!data) {
            const pinned = !!r.pins;
            r.mannequinRoot.position.x = -0.5;
            other.mannequinRoot.position.x = 0.5;
            ground(r);
            if (pinned) r.pins = pinFeet(r);
            ground(other);
            r._applyCameraFromScene({distance:Math.max(2.7,r.getCameraState().distance)});
        } else place(other, data);
        if (other.savedProps.length) {
            this.switch();
            try { await this.realizeProps(); } finally { this.switch(); }
        }
        r.markDirty();
    }

    switch() {
        const r = this.r, other = r.partner, e = this.editor;
        if (!other) return;
        this.settle();
        e._deselect();
        const props = this.store.getState().props;
        for (const key of fields) [r[key], other[key]] = [other[key], r[key]];
        [e._history, other.history] = [other.history, e._history];
        e._gender = r._gender;
        e._ikController = new IKController({bones:r.bones});
        this.active = this.active === 'A' ? 'B' : 'A';
        this.sync({props:other.savedProps});
        other.savedProps = props;
        this.refresh?.();
    }

    remove() {
        if (this.active === 'B') this.switch();
        const other = this.r.partner;
        if (!other) return;
        for (const group of [other.mannequinRoot, other._skeletonLines]) {
            group.removeFromParent();
            group.traverse(o => {
                o.geometry?.dispose();
                o.material?.dispose?.();
            });
        }
        this.r.partner = null;
        this.r.markDirty();
    }

    async duel() {
        this.previous = this.snapshot();
        if (!this.r.partner) await this.add();
        for (const actor of this.r.actors) {
            const left = (actor === this.r) === (this.active === 'A');
            actor.pins = null;
            actor.mannequinRoot.position.set(left ? -0.49 : 0.49,0,0);
            actor.mannequinRoot.rotation.y = left ? 1.25 : -1.25;
            const pose = presetToPose(presetById(left ? 'jab' : 'guard'));
            for (const [name,bone] of actor.bones) bone.quaternion.copy(pose[name]);
            for (const [name,q] of Object.entries(buildPresetPose('Pięść'))) actor.bones.get(name)?.quaternion.fromArray(q);
            ground(actor);
        }
        this.editor._deselect();
        this.editor._history.clear();
        this.r.partner.history.clear();
        this.sync(this.store.getState());
        this.r._applyCameraFromScene({distance:2.7});
    }
}
