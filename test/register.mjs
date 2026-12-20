// test/register.mjs
// 测试引导：注册 TS 无扩展名解析 hook。
// 源码内部导入遵循宿主 bundler 约定（'./journal' 无扩展名），Node 原生 ESM 不认 ——
// 此 hook 在解析失败时补 .ts 后缀重试。仅测试环境使用；宿主运行时用自己的加载器。
// M5-2（测试环境隔离）：强制 legacy 系统路径 —— 测试绝不连活着的 DSH 宿主
// 微服务（宿主在跑时，物理后端会收养 8421 服务并留下 keep-alive socket 与
// python 子进程 ⇒ 测试进程事件环不排空、runner 挂起。legacy 路径在无屏环境
// 诚实抛错并被消费方 catch —— 确定性隔离（CI 语义与宿主停机时逐位一致）。
if (!process.env.DSH_FORCE_LEGACY_SYSTEM) {
  process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
}
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);
