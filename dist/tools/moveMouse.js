import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import { toolErr, toolOk } from '../toolResult.js';
import { normalizedToPixel } from '../pointerCoordinates.js';
/** 兼容旧引用；统一实现见 pointerCoordinates。 */
export { normalizedToPixel as moveMousePixel } from '../pointerCoordinates.js';
/** 无点击鼠标移动：悬停、揭示自动隐藏任务栏、触发 hover 反馈，绝不按下按钮。 */
export function createMoveMouseTool(config) {
    return defineTool({
        name: 'move_mouse',
        description: 'Moves the mouse pointer without pressing any button. Use this for hover feedback, ' +
            'revealing an auto-hidden taskbar by parking the pointer at the bottom edge, or inspecting ' +
            'a control without clicking it. This primitive never clicks and never triggers approval or notarization gates.',
        parameters: {
            x: { type: 'number', required: true, description: 'Normalized X coordinate in [0,1], relative to the primary display.' },
            y: { type: 'number', required: true, description: 'Normalized Y coordinate in [0,1]. y=1.0 is the bottom edge.' },
            duration_ms: {
                type: 'number',
                description: 'Optional smooth movement duration in milliseconds, 0–2000. Default 0 (instant).',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            const finite = (value) => typeof value === 'number' && Number.isFinite(value);
            if (!finite(args.x) || !finite(args.y) || args.x < 0 || args.x > 1 || args.y < 0 || args.y > 1) {
                return '[Error]: Coordinates must be finite numbers in [0,1] (normalized).';
            }
            const durationMs = args.duration_ms ?? 0;
            if (!finite(durationMs) || durationMs < 0 || durationMs > 2000) {
                return '[Error]: duration_ms must be a finite number from 0 through 2000.';
            }
            try {
                const size = await system.getScreenSize(true);
                const pixel = normalizedToPixel(args.x, args.y, size);
                if (config.dryRun === true) {
                    return toolOk(`Dry-run: mouse would move to (${args.x}, ${args.y}) without clicking.`, { dry_run: true, normalized: { x: args.x, y: args.y }, absolute_pixels: pixel, duration_ms: durationMs }, 'No physical movement occurred. Re-run with dryRun disabled when ready.');
                }
                await system.moveMouse(pixel.x, pixel.y, durationMs);
                return toolOk(`Mouse moved to (${args.x}, ${args.y}) without clicking.`, { normalized: { x: args.x, y: args.y }, absolute_pixels: pixel, duration_ms: durationMs, button_pressed: false }, 'Pointer moved only; no button was pressed. Use take_screenshot to inspect any hover or taskbar reveal.');
            }
            catch (error) {
                return toolErr('move_mouse', error?.message ?? String(error), 'Check the physical service and retry. Do not substitute click_mouse when you only need hover.');
            }
        },
    });
}
