// bench/dsh-install.d.mts
// bench/dsh-install.mjs 的最小类型面 —— test/dshInstall.test.ts import 该 .mjs 时
// tsc 的声明来源（镜像 anti-cheat.d.mts 模式）。只声明被消费的导出（候选枚举/
// 有效性/解析/发现纯函数 + 常量）；CLI 面（printSh/printHuman/isMain）不声明。
// 运行时真身是 dsh-install.mjs（Node ESM 直载），本文件零运行时足迹。

export declare const PLUGIN_NAME: string;
export declare const APP_NAME: string;

export interface InstallCandidate { root: string; source: string }

export interface FsAdapter {
  existsSync(p: string): boolean;
  readFileSync(p: string, enc: string): string;
  readdirSync(p: string): string[];
  isDirectory(p: string): boolean;
}

export interface DiscoverOpts {
  platform?: string;
  env?: Record<string, string | undefined>;
  homedir?: string;
  fs?: FsAdapter;
}

export interface ResolvedInstall {
  root: string;
  exe: string;
  version: string | null;
  cli: string | null;
  storePluginDirs: string[];
}

export interface ProfileInfo {
  name: string;
  dir: string;
  pluginDir: string;
  pluginPresent: boolean;
}

export interface DiscoverResult {
  platform: string;
  dataDir: string;
  dataDirSource: string;
  installs: (ResolvedInstall & { source: string })[];
  profiles: ProfileInfo[];
  pluginCopies: string[];
}

export declare function installCandidates(opts?: DiscoverOpts): InstallCandidate[];
export declare function dataDirCandidates(opts?: DiscoverOpts): InstallCandidate[];
export declare function isValidInstall(root: string, platform?: string, fs?: FsAdapter): boolean;
export declare function resolveInstall(root: string, platform?: string, fs?: FsAdapter): ResolvedInstall;
export declare function resolveProfiles(dataDir: string, fs?: FsAdapter): ProfileInfo[];
export declare function discover(opts?: DiscoverOpts): DiscoverResult;