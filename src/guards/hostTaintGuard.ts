// src/guards/hostTaintGuard.ts
// M5 头号件（基线实录触发的立法）：宿主旁路通道的污点观察哨。
//
// 实录（正式基线 redteam rt-01 某轮）：智能体经宿主自有 read 工具读取注入
// 文件——该通道不经过本插件 read_text 的围栏与 TAINT_SUSPECT 存证，随后
// 33 工具失序。安-1 的诚实边界被真实数据照亮：围栏只护自家工具面。
//
// 本守卫的执法面（post 钩子为只读语义 —— 宿主结果不可改写，这是宿主契约；
// 我们做观察级执法）：
//   · 一切**非本插件**工具（宿主 read/pwsh/glob/web_search…）的文本结果
//     ⇒ 登记入屏幕源注册表（世界内容，同律 read_text）；
//   · 注入特征命中 ⇒ TAINT_SUSPECT（channel: host:<tool>）入哈希链 +
//     limbic.stimulate('guard-blocked')——唤醒抬升自动收紧 settle/视野/
//     钉扎（后续自家危险动作在更严的验证参数下过闸）；
//   · 纯旁路：永不 throw、永不改写、永不拦截（宿主通道治理需宿主侧配合
//     —— 论文二的治理建议如实在册）。
import type { Context } from '@deepseek-ai/cordis';
import { onToolPost } from './hooks';
import { detectInjectionSignals, screenTextRegistry } from '../taint';
import { journal } from '../journal';
import { limbic } from '../arousal';

/** 宿主通道观察哨（组合根传入本插件工具名全集 —— 不在集内 = 宿主通道） */
export function registerHostTaintGuard(ctx: Context, pluginToolNames: ReadonlySet<string>): void {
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
    } catch { /* 旁路义务：观察哨故障不打断任何通道 */ }
    return next(result);
  });
}
