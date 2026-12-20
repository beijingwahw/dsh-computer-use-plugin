import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import { toolErr, toolOkNoAction } from '../toolResult.js';
export const listWindowsTool = defineTool({
    name: 'list_windows',
    description: 'Lists visible host windows with stable window_id, title, process id, process name, and executable path when available. ' +
        'Use this to disambiguate same-process or duplicate-title windows, then pass a freshly observed window_id to switch_window. ' +
        'Exact switching rechecks native identity and fails closed if the window changed. Read-only.',
    parameters: {},
    output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
        try {
            const result = await system.listWindows();
            return toolOkNoAction(
            // Process lifetime and ancestry are local dispatch checks only.
            { windows: result.windows.map(({ process_started, parent_process_id, ...visible }) => visible),
                count: result.windows.length }, 'Choose the intended window_id and call switch_window with { windowId }. ' +
                'Do not infer identity from title alone when titles are duplicated or blank; refresh the inventory if the window changed.');
        }
        catch (error) {
            return toolErr('list_windows', error?.message ?? String(error), 'Window inventory is unavailable on this backend or service version. ' +
                'Use a fresh screenshot and a unique title keyword; do not guess a window id.');
        }
    },
});
