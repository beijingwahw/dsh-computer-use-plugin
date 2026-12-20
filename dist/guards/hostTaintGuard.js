import { onToolPost } from './hooks.js';
import { detectInjectionSignals, screenTextRegistry } from '../taint.js';
import { journal } from '../journal.js';
import { limbic } from '../arousal.js';
/** 宿主通道观察哨（组合根传入本插件工具名全集 —— 不在集内 = 宿主通道） */
export function registerHostTaintGuard(ctx, pluginToolNames) {
    onToolPost(ctx, async (call, result, next) => {
        try {
            if (!pluginToolNames.has(call.name)) {
                const text = typeof result === 'string' ? result.slice(0, 4000) : '';
                if (text) {
                    const signals = detectInjectionSignals(text);
                    screenTextRegistry.register(text);
                    screenTextRegistry.markInjectionSuspect(text, signals.hits, `host:${call.name}`);
                    if (signals.suspicious) {
                        await journal.appendMarker({
                            kind: 'TAINT_SUSPECT', channel: `host:${call.name}`,
                            evidence: `${signals.hits.join(',')} :: ${text.slice(0, 160)}`,
                        });
                        limbic.stimulate('guard-blocked');
                        console.warn(`[HostTaint] host tool "${call.name}" returned injection-style content ` +
                            `(${signals.hits.join(',')}) — flagged on-chain; verification parameters tightened via arousal`);
                    }
                }
            }
        }
        catch { /* 旁路义务：观察哨故障不打断任何通道 */ }
        return next(result);
    });
}
