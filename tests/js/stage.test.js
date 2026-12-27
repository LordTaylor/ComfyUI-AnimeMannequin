import {it, expect, vi} from 'vitest';
import * as THREE from '../../static/lib/three.module.js';
import { Stage, pinFeet, solveFeet } from '../../static/src/stage.js';
import { fitPose } from '../../static/src/photo-fit.js';
import { IKController } from '../../static/src/ik-controller.js';
import { AppStore } from '../../static/src/app-store.js';

function rig(gender) {
    const root = new THREE.Group();
    const bones = new Map();
    function add(name,parent,x,y,z) {
        const b = new THREE.Object3D();
        b.position.set(x,y,z);
        parent.add(b);
        bones.set(name,b);
        return b;
    }
    const torso = add('torso',root,0,1,0);
    for(const n of ['spine','chest','neck','head','pelvis']) add(n,torso,0,0,0);
    for(const side of ['L','R']) {
        const x = side === 'R' ? -.15 : .15;
        const thigh = add('thigh_'+side,torso,x,0,0);
        const shin = add('shin_'+side,thigh,0,-.45,.12);
        add('foot_'+side,shin,0,-.45,-.12);
        const arm = add('upper_arm_'+side,torso,x,.4,0);
        const elbow = add('forearm_'+side,arm,0,-.25,0);
        add('hand_'+side,elbow,0,-.25,0);
    }
    return {_gender:gender,_bones:bones,_mannequinRoot:root,_bustCfg:{},proportions:{},
        get bones(){return this._bones;},get mannequinRoot(){return this._mannequinRoot;},
        getSceneData(){return {gender:this._gender};},
        markDirty:vi.fn(),_applyJointColorModeInternal:vi.fn()};
}

it('keeps A first while editing B and returns the right history, pins and bones',()=>{
    const r=rig('F'), b=rig('M'), store=new AppStore();
    const editor={_deselect:vi.fn(),_history:{id:1}};
    r.partner=b;
    b.savedProps=[];
    b.history={id:2};
    const stage=new Stage(editor,r,store,vi.fn());
    const original=r.bones;
    stage.switch();
    expect(editor._history.id).toBe(2);
    r.mannequinRoot.position.x=.42;
    r.pins=pinFeet(r);
    expect(stage.snapshot()).toMatchObject({gender:'F',partner:{gender:'M',position:[.42,0,0],planted:true}});
    stage.switch();
    expect(editor._history.id).toBe(1);
    expect(r.bones).toBe(original);
    expect(r.pins).toBeFalsy();
    expect(b.pins).toHaveLength(2);
});

it('holds reachable ankles after moving the hips on a rotated actor',()=>{
    const actor=rig('F');
    actor.mannequinRoot.rotation.y=.6;
    actor.pins=pinFeet(actor);
    actor.bones.get('torso').position.y-=.1;
    const ik=new IKController({bones:actor.bones});
    solveFeet(actor,ik);
    for(const pin of actor.pins) {
        expect(ik.effectorWorld('leg_'+pin.side).distanceTo(pin.target)).toBeLessThan(1e-5);
    }
});

it('maps a horizontal left arm and restores the original rig until commit',()=>{
    const actor=rig('M');
    const points=Array.from({length:33},()=>({visibility:0}));
    for(const [i,x,y] of [[11,.2,0],[12,-.2,0],[23,.1,.4],[24,-.1,.4],[13,.5,0]]) {
        points[i]={x,y,z:0,visibility:1};
    }
    const result=fitPose(actor,points);
    const q=new THREE.Quaternion().fromArray(result.bones.upper_arm_L.rotation);
    expect(new THREE.Vector3(0,-1,0).applyQuaternion(q).x).toBeCloseTo(1);
    expect(actor.bones.get('upper_arm_L').quaternion.w).toBe(1);
    points[11].visibility=0;
    expect(()=>fitPose(actor,points)).toThrow(/shoulders/);
});

it('avoids store writes during camera changes with planted feet',()=>{
    const r=rig('M'), store=new AppStore();
    const stage=new Stage({gender:'M',_ikController:new IKController({bones:r.bones})},r,store);
    expect(stage.model('custom')).toBe('M');
    expect(stage.model('F')).toBe('F');
    r.pins=pinFeet(r);
    r._dirty=true;
    stage.settle();
    const notify=vi.fn();
    store.subscribe(notify);
    stage.settle();
    expect(notify).not.toHaveBeenCalled();
});

it('serializes competing restores and keeps the previous full scene',async()=>{
    const r=rig('F');
    const stage=new Stage({},r,new AppStore(),vi.fn());
    const events=[];
    stage.load=async data=>{
        events.push('begin'+data.id);
        await Promise.resolve();
        r.mannequinRoot.position.x=data.id;
        events.push('end'+data.id);
    };
    await Promise.all([stage.restore({id:1}),stage.restore({id:2})]);
    expect(events).toEqual(['begin1','end1','begin2','end2']);
    expect(stage.previous.position[0]).toBe(1);
});

it('allows cancelling a solo replacement while B exists',async()=>{
    const r=rig('F');
    r.partner=rig('M');
    const stage=new Stage({},r,new AppStore(),vi.fn());
    stage.load=vi.fn();
    vi.stubGlobal('window',{confirm:()=>false});
    try {
        await stage.restore({position:[0,0,0]}, {confirmRemoval:true});
        expect(stage.load).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
});

it('finishes the model swap and prop reload before the next stage operation',async()=>{
    const r=rig('F'), events=[];
    const editor={setGender:async gender=>{await Promise.resolve(); events.push(gender);}};
    const stage=new Stage(editor,r,new AppStore(),async()=>events.push('props'));
    await Promise.all([stage.setGender('M'),stage.enqueue(()=>events.push('switch'))]);
    expect(events).toEqual(['M','props','switch']);
});
