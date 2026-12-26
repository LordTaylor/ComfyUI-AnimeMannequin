// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { ComfyuiBridge } from '../../static/src/comfyui-bridge.js';

test('snapshot captures scene and maps in one turn, preserving MakeImages', async () => {
    let pose = 'A';
    const bridge = new ComfyuiBridge(
        { getSceneData: () => ({ pose }) },
        { captureImages: () => ({ depth: pose }) },
    );
    const source = { postMessage: vi.fn() };
    try {
        const capture = bridge._handleCall({ method: 'CaptureSnapshot' }, source);
        pose = 'B';
        await capture;
        expect(source.postMessage.mock.calls[0][0].payload).toEqual({
            images: { depth: 'A' }, scene: { pose: 'A' },
        });
        await bridge._handleCall({ method: 'MakeImages' }, source);
        expect(source.postMessage.mock.calls[1][0].payload).toEqual({ depth: 'B' });
    } finally {
        bridge.dispose();
    }
});
