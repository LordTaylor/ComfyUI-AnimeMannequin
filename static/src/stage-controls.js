import { ground, pinFeet, plant } from './stage.js';
import { detect, fitPose } from './photo-fit.js';

export function mountStage(stage) {
    const { r, editor } = stage;
    const get = id => document.getElementById(id);
    const bar = get('stage');
    const status = get('stage-status');
    const axes = {
        x:[-2,2,.01], z:[-2,2,.01], turn:[-180,180,1], size:[.5,1.5,.01],
    };
    function refresh() {
        const root = r.mannequinRoot;
        for (const [k,v] of Object.entries({x:root.position.x,z:root.position.z,
            turn:root.rotation.y*180/Math.PI,size:root.scale.x})) {
            get('stage-'+k).value = v;
        }
        for (const slot of ['A','B']) get('actor-'+slot).setAttribute('aria-pressed',stage.active===slot);
        get('actor-B').textContent = r.partner ? 'B' : '+ B';
        get('previous-scene').hidden = !stage.previous;
        get('remove-B').hidden = !r.partner;
        get('btn-gender').textContent = editor.gender;
        get('pin-feet').setAttribute('aria-pressed',!!r.pins);
        get('pin-feet').textContent = r.pins ? 'Unlock feet' : 'Plant feet';
    }
    stage.refresh = refresh;
    for (const [k,[min,max,step]] of Object.entries(axes)) {
        const slider = get('stage-'+k);
        Object.assign(slider,{min,max,step});
        slider.oninput = () => {
            const root = r.mannequinRoot;
            const value = Number(slider.value);
            if (k === 'turn') root.rotation.y = value*Math.PI/180;
            else if (k === 'size') root.scale.setScalar(value);
            else root.position[k] = value;
            ground(r);
            if (r.pins) r.pins = pinFeet(r);
        };
    }
    async function run(action) {
        if (bar.disabled) return;
        bar.disabled = true;
        status.textContent = '';
        try { await stage.enqueue(action); }
        catch (err) { status.textContent = err.message; console.error(err); }
        finally { bar.disabled = false; refresh(); }
    }
    get('actor-A').onclick = () => run(()=>{ if (stage.active==='B') stage.switch(); });
    get('actor-B').onclick = () => run(async()=>{
        if (!r.partner) await stage.add();
        if (stage.active==='A') stage.switch();
    });
    get('remove-B').onclick = () => run(()=>{
        if (confirm('Remove B and its props from the scene?')) stage.remove();
    });
    get('previous-scene').onclick = () => run(async()=>{
        if (!stage.previous) return;
        const previous = stage.previous;
        stage.previous = stage.snapshot();
        await stage.load(previous);
    });
    get('duel').onclick = () => run(()=>stage.duel());
    get('pin-feet').onclick = () => run(()=>{
        if (r.pins) r.pins = null;
        else plant(r);
    });
    get('fit-photo').onclick = ()=>get('pose-photo').click();
    get('pose-photo').onchange = e => run(async()=>{
        const file = e.target.files[0];
        if (!file) return;
        e.target.value = '';
        status.textContent = 'Reading pose locally…';
        const found = await detect(file);
        // Validate both detections before any destructive changes or adding a rig.
        for (const {pose} of found) fitPose(r,pose);
        if (found.length === 2 && !r.partner) await stage.add();
        const original = stage.active;
        try {
            for (const [i,{pose}] of found.entries()) {
                if (found.length===2 && stage.active!==['A','B'][i]) stage.switch();
                const fitted = fitPose(r,pose);
                if (found.length===2) {
                    const spacing = Math.max(.4, Math.min(1, (found[1].x-found[0].x)*1.6));
                    r.mannequinRoot.position.x = i ? spacing : -spacing;
                }
                r.pins = null;
                editor.applySceneWithUndo(fitted);
                ground(r);
            }
            status.textContent = found.length===2 ? 'Fitted A + B' : 'Fitted '+stage.active;
        } finally { if (stage.active!==original) stage.switch(); }
    });
    refresh();
}
