// src/config.ts
// DSH 规范：「两个部署可能想要不同值的一切都必须是配置字段」。
// 原项目地层中散落的全部魔法数字（1280/1440、q60/q75、窗口=3、熔断=3、1000 字符）
// 在此统一收敛为带默认值的配置。
import Schema from '@deepseek-ai/schemastery';
// ΤΕΛ-8b（D-G25① 收口）：federationEpsilon 的域上界单源对接 —— 从 federation 侧
// 导入 PRIVACY_BUDGET_EPSILON_TOTAL（ΠΑΝ-70 的 validFederationEpsilon 判据参数，
// sync/mint 入口已按它 fail-closed）。config 层前置校验共用同一上界：federation
// 侧将来收紧总预算而 config 未跟 ⇒ 域外值在装载期即被拒（配置面不撒谎），绝不
// 出现「config 放行 / federation 拒铸」的两处立法漂移。无环：digest 仅依赖
// dialects/random，不回指本模块。
import { PRIVACY_BUDGET_EPSILON_TOTAL } from './federation/digest';

// ─── ΠΑΝ-105（配置域执法）：数值字段的全量区间墙 ───
//
// 病灶（C1-1 M6）：120+ 字段全量零域校验 —— maxImageCount=0 会让上下文窗
// 「即入即逐」churn、pinBudget/probeMemoryCapacity 等被裸用、比率字段可配出
// 域外值，消费侧只有零星 Math.max 收口。「配置面不许撒谎」方言的执法面就是
// 这里：**域外值在配置装载期即被拒**（schemastery 原生 min/max —— 宿主解析
// 配置时抛 ValidationError，插件带明确病灶信息拒绝启动），绝不带着静默钳制
// 出来的值假装「用户要的就是这个」。
//
// 域表原则（逐字段按既有文档语义立法，缺省值全部落在域内）：
//   · 比率/相似度类 ∈ [0,1]；严格 (0,x) 的开域用最小正数下界近似（0.001/0.0001）
//     —— schemastery 只有闭域；
//   · 超时/时长类 > 0（文档明示 0 = 关闭/无限等待的字段除外，如 ioTimeoutMs）；
//   · 容量类 ≥ 1（文档明示 0 = 禁用该器官的字段除外，如 somSparseBudget/
//     subconsciousCapacity/autonomyW1ClickRetryMax）；
//   · 差分隐私 ε ∈ (0,10]（federationEpsilon 用 0.001 下界近似开区间；
//     ΤΕΛ-8b：上界已单源对接 federation 的 PRIVACY_BUDGET_EPSILON_TOTAL）。
//
/** 已知边界（诚实申报，不装不存在的能力）：NaN 穿透 schemastery 的 min/max
// 比较（NaN 与任何数比较均 false）——类型层面的垃圾在装载期仍会被
// Schema.number() 的 typeof 检查拦下，但 NaN 是合法 number 类型；消费侧的
// intOr/numOr/Number.isFinite 防御族（ΠΑΝ-111）是该边界的第二道闸。
/** ΠΑΝ-105：域约束数值铸造（min/max 进 Schema meta —— 声明序/缺省/描述面全部保持）。
 *  运行时库的 Schema.prototype 携带 min/max（lib 逐字段校验抛 ValidationError），
 *  本地类型桩（types/dsh-stubs.d.ts）尚未申报 —— 此处以结构化收窄补齐签名，
 *  不改共享桩文件；执法性由 pan105-113 测试直接验证（域外值必须抛）。 */
type NumberSchema = ReturnType<typeof Schema.number>;
/** 结构化收窄：min/max 链式自返（运行时原型已具备 —— 见 lib 的 prototype 装配） */
type BoundedNumberSchema = NumberSchema & {
  min(v: number): BoundedNumberSchema;
  max(v: number): BoundedNumberSchema;
};
const bNum = (min: number, max: number): NumberSchema => {
  const s = Schema.number() as BoundedNumberSchema;
  return s.min(min).max(max);
};

export interface Config {
  /** nut-js 鼠标移动速度(ms)，值越大移动越慢、越像人类（来自「双手纪元」） */
  mouseSpeed: number;
  /** 截图压缩宽度。纯视觉架构下画质优先，故默认 1440 而非 1280（来自「纯视觉定型纪元」） */
  compressWidth: number;
  /** JPEG 压缩质量，Token 杀手三参数之一（来自「Token 经济纪元」） */
  jpegQuality: number;
  /** SoM 网格分割数，0 = 关闭网格（来自 readme 承诺，原代码缺失，此处补全） */
  gridDivisions: number;
  /** 上下文滑动窗口保留的真实图片数（来自 contextManager 地层） */
  maxImageCount: number;
  /** 熔断阈值：连续失败次数（来自「守卫纪元」） */
  maxConsecutiveFailures: number;
  /** type_text 单次输入长度上限，防注入超长文本（来自 typeText 早期地层，迭代中曾丢失，此处找回） */
  maxTextLength: number;
  /** 启用 UI 元素 ID 寻址混合模式（来自「结构化清单纪元」，需注入无障碍 Provider） */
  enableElementIdMode: boolean;
  /** 本地视觉模型地址（如 http://127.0.0.1:8000/parse_gui），留空禁用（来自「混合架构纪元」） */
  localVisionApi: string;
  // ─── 世界级升级新增 ───
  /** 行为效果验证：动作前后 dHash 对比，检测盲点（点了没反应）（突破一） */
  verifyActions: boolean;
  /** 动作后等待 UI 响应的沉淀时间(ms)，再取 after 指纹 */
  actionSettleMs: number;
  /** 相似度高于此值判定为疑似无效操作（0~1） */
  noopSimilarityThreshold: number;
  /** 验证生效且带 target_description 的点击自动写入 UI 记忆（突破二） */
  autoRemember: boolean;
  /** 启用场景式 UI 记忆（remember_ui / recall_ui 工具） */
  enableUIMemory: boolean;
  /** UI 记忆容量（条） */
  uiMemoryCapacity: number;
  /** 启用行动日志与重放（突破三） */
  enableJournal: boolean;
  /** 日志 JSONL 落盘路径，留空仅内存 */
  journalPath: string;
  /** 单次重放步数上限 */
  replayMaxSteps: number;
  /** 干跑模式：动作类系统调用只记录不执行，截图仍真实（提示词调试/演示） */
  dryRun: boolean;
  // ─── 第二轮优化创新 ───
  /** 变化门控：与窗口内最新指纹汉明距离 <= 此值 ⇒ 判定屏幕未变，不重截图（省 Token/省管线） */
  stableScreenDistance: number;
  /** 自适应稳定等待：轮询至屏幕稳定再验证（动画期不误判）；false 则固定 actionSettleMs */
  adaptiveSettle: boolean;
  // ─── 第三轮创新 ───
  /** 区域验证半径（屏幕宽度比例）；聚焦动作点邻域指纹，放大局部反馈；0 = 禁用 */
  regionVerifyRadius: number;
  /** 焦点有效期(ms)：点击后多久内 type_text 可复用其坐标做区域验证 */
  focusMaxAgeMs: number;
  // ─── 第四轮创新 ───
  /** 启用本地 OCR（tesseract.js）：read_text / find_text 工具 + 语义核对。语言包首次使用需联网下载。
   *  ΑΝΒ-4（D5-C 案能力腿）：缺省翻 true —— OCR 是纯能力面（本地推理零 API 成本、
   *  RapidOCR/tesseract 双路径已验），缺省关曾致 read_text/find_text「部署首日即不可达」
   *  且零告警（R5-1 L4 六轮 retry 实证）。另两键（autonomyEnabled/enableElementIdMode）
   *  保持 opt-in —— 安全/资源姿态不变（D5-C 边界，缺席披露制度补齐可见性）。 */
  enableOcr: boolean;
  /** OCR 语言，如 'eng'、'chi_sim+eng' */
  ocrLang: string;
  // ─── R2-3（焦点保卫）：宿主窗口自抬抢焦的 type_text 前置校验 ───
  /** 打字防串窗开关：type_text 派发前校验前台窗口，命中宿主标记 ⇒ 先复焦、复焦失败诚实失败（绝不把字打进宿主聊天框污染下一回合 prompt）；false = 完全关闭（旧行为） */
  typeFocusGuard: boolean;
  /** 点击防串窗开关：宿主点击派发前必须与最新截图/切窗目标标题一致。 */
  clickFocusGuard: boolean;
  /** 宿主窗口标记（CSV，小写子串匹配前台标题）：前台命中即视为宿主抢焦；空 = 用内置缺省表 */
  hostWindowMarkersCsv: string;
  // ─── Z 纪元（Z-1 世界行动引擎）───
  /** 启用交互性探针：find_text 命中先做悬停物理实验（光标形态 + 悬停重绘），对话文本不再被当成入口 */
  enableInteractivityProbe: boolean;
  /** 探针悬停停留(ms)：低于常见 tooltip 延迟，足够 hover 高亮生效 */
  probeDwellMs: number;
  /** 探针区域指纹半径（屏幕比例）：按钮级邻域，小而准 */
  probeRegionRadius: number;
  /** 悬停重绘判定阈值：区域相似度低于此值 ⇒ 判定 hover 高亮出现 */
  probeRepaintThreshold: number;
  /** find_text 单次探针目标上限：控制物理实验时长（每点 ≈ dwell + 2 次指纹） */
  probeMaxTargets: number;
  /** Z-1d 判决记忆化：同场景（指纹相似度 ≥ 阈值）复用判决，实验成本摊销到每场景一次 */
  enableProbeMemory: boolean;
  /** 判决记忆 TTL(ms)：超时即失效重实验（场景漂移的双保险） */
  probeMemoryTtlMs: number;
  /** 判决记忆容量（LRU 驱逐） */
  probeMemoryCapacity: number;
  /** 判决记忆场景匹配阈值（整屏指纹相似度） */
  probeMemorySceneSimilarity: number;
  /** 判决召回的点距半径（归一化）：OCR bbox 微抖的容忍带 */
  probeRecallRadius: number;
  // ─── AA 纪元（AA-1 世界跳转引擎）───
  /** 启用 open_url 工具：URL 感知（提取/归一/scheme 白名单）+ 系统默认浏览器跳转 */
  enableOpenUrl: boolean;
  // ─── 第五轮创新 ───
  /** 启用自进化技能库（save_skill / match_skill / run_skill + 自动归纳） */
  enableSkillLibrary: boolean;
  /** Γ 编-1：计划采样宽度（1 = 单次拆解不评分 —— 零回归缺省） */
  planBreadth: number;
  /** Γ 编-2：失败重规划预算（0 = 旧 fail-fast） */
  planMaxReplans: number;
  /** Λ 忆-1：诱导时自动为带描述的 click 步附选择器（缺省关 = 零回归） */
  skillAutoSelector: boolean;
  /** Λ 忆-2：任务终局教训双写（缺省关 —— 需宿主 LLM 在场） */
  enableLessonWriter: boolean;
  /** 感-4：屏幕观察哨 —— 后台事件驱动感知（弹窗推送等；缺省关 = 拉取式旧行为） */
  enableScreenWatcher: boolean;
  /** Λ-2：成功轨迹离线归纳工作流伪代码（需宿主 LLM；缺省关） */
  enableWorkflowInduction: boolean;
  /** 技能库持久化路径（JSON）；留空仅内存。配置后技能跨会话存活 */
  skillLibraryPath: string;
  /** 复杂任务成功后自动把轨迹归纳为技能 */
  autoInduceSkills: boolean;
  /** 启用风险闸门：凭据类输入交还用户，Agent 不代劳 */
  enableRiskGate: boolean;
  /** 风险词（逗号分隔）：点击目标描述或待输文本命中即拦截 */
  riskPatterns: string;
  // ─── 第六轮创新 ───
  /** 启用不可逆操作审批闸门：危险目标需一次性令牌方可执行 */
  enableApprovalGate: boolean;
  /** 不可逆操作词（逗号分隔）：target_description 命中即需 request_approval 令牌 */
  dangerPatterns: string;
  /** 审批令牌初始有效期(ms)：一次用户确认覆盖整个任务的重试窗口（V 纪元：验收式消费） */
  approvalTokenTtlMs: number;
  /** 单令牌物理尝试次数上限：验收失败自动重试免二次确认，超限焚毁需重新审批 */
  approvalMaxAttempts: number;
  // ─── W6R（安全收口）：危险令牌路径的验证旁路双重逃生门 ───
  /**
   * 【风险开关，缺省 false】允许 dangerous 分级（审批令牌 / beginAttempt-consume 路径）
   * 的动作在「效果验证不可用 / 新鲜度探针缺席 / 金丝雀探针缺席」时仍然派发。
   *
   * 缺省 false 时的执法（fail-closed）：
   *   · verifyActions=false 单独关闭 ⇒ dangerous 令牌动作在派发前被拒
   *     （reason=effect-verification-required）—— 效果验证是 V 纪元验收式消费的
   *     依据，不允许被总开关静默旁路成「令牌派发即焚」；
   *   · 危险令牌动作派发前的接地新鲜度探针缺席/失败 ⇒ 拒绝派发
   *     （reason=freshness-probe-unavailable）；
   *   · 金丝雀试演在携带审批令牌的调用上探针缺席/失败 ⇒ 拦截该调用。
   *
   * true（显式逃生门）时的回退：上述三处恢复 degraded 放行 / 旧方言；且与
   * verifyActions=false **同时**配置时，危险动作跳过效果验证（acceptance 回到
   * unverified-dispatch-consumed 旧方言）。注意：单独 allowUnverifiedDangerous=true
   * 而 verifyActions=true 时效果验证照常执行（双钥匙语义 —— 绕过验证必须两把
   * 钥匙同时显式插入）；新鲜度 drifted（主动漂移证据）在任何配置下都照常拦截。
   *
   * 风险声明：true 意味着不可逆动作可能在未经验证 / 未探针的世界状态下执行，
   * 仅供明确接受该风险的部署（离线演示、受控实验、无截图能力的降级环境）。
   */
  allowUnverifiedDangerous: boolean;
  // ─── 第七轮创新：工程卓越（可观测/可审计/可恢复） ───
  /** 启用遥测：per-tool 成败/noop 率/延迟分位 + 记忆命中率 + get_metrics/self_diagnose 工具 */
  enableTelemetry: boolean;
  /** 全认知状态快照路径（JSON，原子写）；留空禁用。配置后启动自动恢复、卸载自动保存 */
  checkpointPath: string;
  // ─── 创世纪（B-5~B-8）：外部护栏 + Token 硬预算 + 语义弹窗 ───
  /** 本地视觉 API 超时（毫秒）：挂起时快速失败，agent 不永挂 */
  visionApiTimeoutMs: number;
  /** 截图降级摘要（B-6）：驱逐前 OCR 提取遗留文本，旧图保留语义「遗像」而非空占位 */
  enableLegacySummary: boolean;
  /** 遗像摘要字符预算（B-6）：防 OCR 长文反噬 Token */
  legacySummaryMaxChars: number;
  /** 上下文图片累计体积硬预算 KB（B-7）：与张数上限双约束，Token 溢出结构不可能 */
  maxContextImageKb: number;
  /** 弹窗语义词表（B-8）：OCR 命中任一词 ⇒ 语义弹窗判定（与几何启发式互补） */
  popupKeywords: string;
  // ─── 认知升维（C-1~C-5）：直觉/想象力/自我意识/群体智慧 ───
  /** C-1 意图感知验证：动作可携带 expected_effect，物理规则引擎裁决（无期望时零回归） */
  intentVerify: boolean;
  /** C-1 物理规则启用清单（逗号分隔）；空 = 全部启用 */
  physicsRules: string;
  /** C-2 语义技能匹配：向量化嵌入零样本泛化（零依赖，纯 CPU 微秒级） */
  enableSemanticMatch: boolean;
  /** C-2 DNA 重组：match_skill 未命中时自动尝试基因拼接合成新技能 */
  enableRecombination: boolean;
  /** C-4 认知焦点：显著度驱动驱逐 + 核心目标钉扎（关 = 纯 FIFO 回归） */
  salienceFocus: boolean;
  /** C-4 钉扎名额上限（防全钉扎击穿双预算） */
  pinBudget: number;
  /** C-4 潜意识池容量（条）；0 = 禁用灵光一闪 */
  subconsciousCapacity: number;
  /** C-4 既视感触发阈值（dHash 汉明距离） */
  subconsciousMatchDistance: number;
  /** C-5 群体智能中心地址；空 = 零网络行为（本地经验晶体依然生效） */
  swarmEndpoint: string;
  /** C-5 群体同步间隔（ms） */
  swarmSyncIntervalMs: number;
  /** C-5 经验晶体容量（条） */
  crystalCapacity: number;
  // ─── 第四维（D-1）：多智能体协同 —— 一台躯体，多重心智 ───
  /** 启用子代理团队（swarm_dispatch 工具：spawn/status/report/arbitrate） */
  enableSubAgents: boolean;
  /** 团队人数硬顶（spawn 超额即拒绝） */
  maxSubAgents: number;
  /** 每代理步数预算提醒线（动作类工具调用计数） */
  agentRoundSteps: number;
  // ─── 第四维（D-2）：环境重塑 —— 改变世界的权力与复原世界的义务对称 ───
  /** 启用环境重塑（shape_environment 工具：capabilities/apply/restore/undo_log） */
  enableEnvironmentShaper: boolean;
  /** 工作台预设链（如 'raise,maximize'）；空 = 无前置整理 */
  shaperPresets: string;
  /** 卸载/任务终结时自动 restoreAll（造物主的第一美德是复原） */
  shaperAutoRestore: boolean;
  /** 系统级动作闸门（set_contrast 等高影响操作默认禁用） */
  shaperAllowSystemWide: boolean;
  // ─── 第四维（D-3）：量子感知 —— 黑白盒叠加态 ───
  /** 启用量子感知：验证连续失败自动降级叠加态（白盒标注烧入截图，回归纯视觉闭环） */
  enableQuantumSense: boolean;
  /** 连续验证失败降级阈值（世界回击的硬证据才计数；模型自评置信度不算） */
  degradeAfterFailures: number;
  /** 叠加态下连续成功回归黑盒阈值（急救成功出院） */
  quantumRestoreOnSuccess: number;
  /** 叠加态标注节点预算（Token 纪律） */
  quantumMaxNodes: number;
  // ─── 第四维（D-4）：质量医生 —— 数字生命体的免疫系统 ───
  /** 启用质量医生：代码基因 + 因果链合法性审查（诊断只读；机械修复需显式授权） */
  enableQualityDoctor: boolean;
  /** 规则白名单（逗号分隔规则 ID，如 "genesis.io-mutex,smell.empty-catch"；空 = 全启用） */
  doctorRules: string;
  /** 严格模式：铁律违规时在报告中显著标红并令 CLI 退出码非零（绝不抛错中断） */
  doctorStrict: boolean;
  /** 进化记忆持久化路径（doctor-memory.json；跨会话的教训与基线） */
  doctorMemoryPath: string;
  // ─── Φ 纪元（心智纪元）：前额叶预演 / 边缘系统 / 髓鞘化 ───
  /** Φ-1 动作动力学预演：场景类型聚类 + Jeffreys 后验，动作前透明披露历史成败 */
  enableActionDynamics: boolean;
  /** Φ-2 边缘系统：全局唤醒标量做增益调度（受惊多等/看宽/钉牢；唤醒 0 = 零回归） */
  enableLimbicSystem: boolean;
  // ─── 纪元 Ω（GLM-5.3-Flash 云脑皮层）───
  /**
   * GLM 视觉大模型 API Key（GLM_API_KEY/ZHIPUAI_API_KEY/ZAI_API_KEY 之上的配置层优先档）；空 = 走环境变量。
   *
   * W8-A2（密钥落盘边界·如实界定）：本字段所在配置文件的落盘由 cordis 宿主完成
   * （宿主自有配置档），插件只读、绝不自写 —— 宿主侧档位权限不在插件管辖面。
   * 插件侧唯一的明文密钥落盘写点是 vlm-connection.json（ConnectionStore.save，
   * src/vlm/connection.ts），已由共享模块 src/filePerms.ts 加固（写时收紧 +
   * 失败 insecure-perms 诚实降级 + 读时顺手收紧）；展示面统一走 maskKey 打码
   * （src/vlm/connection.ts —— 本模块无自造打码，不重复造轮子）。
   */
  vlmApiKey: string;
  /** GLM OpenAI 兼容基址；默认智谱开放平台 */
  vlmBaseUrl: string;
  /** GLM 视觉模型名；默认 glm-5.3-flash */
  vlmModel: string;
  /** 本地 OCR（服务端 L2 + legacy tesseract）双路径均失败后允许 VLM 云脑兜底读屏（语义核对第三路径） */
  vlmAssistOcr: boolean;
  // ─── 纪元 Ψ（万脑归一：多协议统一层）───
  /** 视觉模型平台 id（openai/anthropic/gemini/qwen/moonshot/doubao/xai/siliconflow/openrouter/ollama/lmstudio/vllm/custom；未知名按 OpenAI 兼容 custom 端点接入）；空 = 自动探测环境变量（GLM envs 优先，其次各平台 envKeys 首命中） */
  vlmProvider: string;
  /**
   * Ψ-10: 回执 bbox 坐标域显式覆写（auto/thousand/pixel）—— 能力表无证据的
   * 未来模型/本地微调脑，由用户按厂商文档明示其坐标域：thousand = 0-1000
   * 归一化（按请求图宽高反算为像素），pixel = 已是像素（零接触）；
   * auto（缺省）= 只认模型家族证据，无证据则诚实标 ambiguous 不猜
   */
  vlmCoordDomain: string;
  /**
   * R3-2: 备选平台链（CSV，如 'anthropic,gemini' 或 'glm=glm-4v-flash'）——
   * 铸成故障切换池，主力失败按序补位；每段可带 '=model' per-brain 模型覆写
   *（显式模型压过 registry 预设缺省；密钥仍走各平台 env 解析）；空 = 不铸池
   */
  vlmFallbackProviders: string;
  // ─── 纪元 Λ（开箱即亮）：零配置解析链 ───
  /** 无任何云脑配置（config 与 env 全空）时自动探测收养本地视觉服务（Ollama/LM Studio/vLLM 环回轻叩，单候选 1.5s 止损） */
  vlmAutoAdoptLocal: boolean;
  /** 全无视觉模型（无存档、无本地、无 env）时自动弹出本机连接向导页（回环 HTTP 服务 + 默认浏览器） */
  vlmOnboardingEnabled: boolean;
  /** 连接向导服务缺省端口（被占则 +1 逐试至 +8） */
  vlmOnboardingPort: number;
  // ─── 纪元 Φ（自主智能环）：autonomous_run 元工具 ───
  /** 启用自主智能环元工具 autonomous_run（自主识别→自主判断→自主执行；关闭时工具不挂载） */
  autonomyEnabled: boolean;
  /** 自主环 UIA 感知接线开关；缺省关，开启后仅在宿主给定 targetWindowId 时读取精确窗口 UIA 树 */
  autonomyUiaPerception: boolean;
  /** 只有明确具名且原生唯一的图标可在两次定位分歧时额外复核全图。默认关闭。 */
  autonomyIconContextCheck: boolean;
  /** Full-window focus view restricted to a unique, exactly named native icon. */
  autonomyIconFocusCheck: boolean;
  /** Require an instance-bound native landing for literal named button icons. */
  autonomyIconRegionCheck: boolean;
  /** Reject uncertain visual targets with local pixel checks and a marked screenshot review. */
  autonomyIconActionabilityCheck: boolean;
  /** Refuse legacy control clicks without instance evidence. */
  autonomyRequireControlIdentity: boolean;
  /** Host-pinned loopback Chromium page for explicit browser_goal only. */
  autonomyBrowserEndpoint: string;
  autonomyBrowserTargetId: string;
  autonomyBrowserPageUrl: string;
  /** Permit explicit panel changes and explicit scrolling drafts on the pinned page. */
  autonomyBrowserExplore: boolean;
  /** Ordered, explicitly named button operations in one pinned document. */
  autonomyBrowserSequence: boolean;
  /** Verify browser button reachability against accessibility and hit testing. */
  autonomyBrowserReachCheck: boolean;
  /** Use trusted CDP mouse press/release for direct button goals and sequences. */
  autonomyBrowserNativeInput: boolean;
  /** Opt in only on an isolated, non-sensitive field with a trusted suggestion provider. */
  autonomyBrowserSuggestions: boolean;
  /** Trusted exercise convention for bare suggestion goals. */
  autonomyBrowserSuggestionSubmit: boolean;
  /** Single, cancellable contact for both suggestion selection and optional submission. */
  autonomyBrowserSuggestionTouch: boolean;
  /** Allow bounded numeric feedback on a dedicated non-sensitive simulation. */
  autonomyBrowserNumericFeedback: boolean;
  /** Use cancellable single contact for every button in numeric exercises. */
  autonomyBrowserNumericTouch: boolean;
  /** Allow branching searches within a single pinned tree. */
  autonomyBrowserTrees: boolean;
  autonomyBrowserMenus: boolean;
  autonomyBrowserPanelActions: boolean;
  /** Allow explicitly scoped button clicks within one visible dialog. */
  autonomyBrowserDialogs: boolean;
  autonomyBrowserLayeredButtons: boolean;
  /** Re-measure the same native sequence buttons only between verified clicks. */
  autonomyBrowserSequenceReflow: boolean;
  /** Bound integer controls and a separately approved submit. */
  autonomyBrowserHighlight: boolean;
  autonomyBrowserPlacement: boolean;
  autonomyBrowserPlacementSubmit: boolean;
  autonomyBrowserReorder: boolean;
  autonomyBrowserReorderSubmit: boolean;
  autonomyBrowserCalendar: boolean;
  autonomyBrowserRanges: boolean;
  /** Allow visual selection and separately opt into acting on questions. */
  autonomyBrowserFigures: boolean;
  autonomyBrowserFigureAnswers: boolean;
  autonomyBrowserVisualChoices: boolean;
  autonomyBrowserChoiceTouch: boolean;
  autonomyBrowserGestureSubmitTouch: boolean;
  autonomyBrowserCardChoice: boolean;
  autonomyBrowserNumberOrder: boolean;
  /** Enable single-surface gestures with separate submit approval. */
  autonomyBrowserSpatial: boolean;
  autonomyBrowserPointRefinement: boolean;
  autonomyBrowserPointSearch: boolean;
  autonomyBrowserPointCalibration: boolean;
  /** Enable node-bound, non-secret text entry and explicit last button. */
  autonomyBrowserForms: boolean;
  autonomyBrowserSearchTemplate: string;
  autonomyBrowserTransfer: boolean;
  autonomyBrowserVisualCount: boolean;
  autonomyBrowserText: boolean;
  autonomyBrowserFocus: boolean;
  autonomyBrowserFields: boolean;
  autonomyBrowserMultiSelect: boolean;
  autonomyBrowserDateOrder: string;
  /** Explicit checkbox/radio changes followed by a named browser button. */
  autonomyBrowserChoices: boolean;
  /** Exact independent state projection required for every explicit browser_goal. */
  autonomyBrowserStatePath: string;
  /** Local contrast and dimmed-surface vetoes without a further model call. */
  autonomyIconPixelCheck: boolean;
  /** Opt in to explicitly named, repeatedly verified native UIA clicks. */
  autonomyNativeControl: boolean;
  /** Opt in to offline lexical resolution for explicit English word choices only. */
  autonomyNativeWordChoices: boolean;
  /** Require the original frame to return twice after isolated peripheral repaint. */
  autonomyNativeReobserve: boolean;
  /** Explicit timed or conditional native sequences in the bound foreground. */
  autonomyNativeTransitions: boolean;
  /** Read named Windows UIA selection states into explicitly named foreground checkboxes. */
  autonomyNativeTransfer: boolean;
  /** Combine already-correct native checkbox reads, never multiple physical inputs. */
  autonomyNativeBatchReadback: boolean;
  autonomyNativeText: boolean;
  /** Frontier Evidence Graph：缺省关；开启后感知/动作/终局证据写入有界跨帧图，不改变默认行为 */
  autonomyEvidenceGraph: boolean;
  /** Frontier Evidence Graph Audit：缺省关；开启后在运行结束输出秘密安全的时间线与因果审计摘要 */
  autonomyEvidenceGraphAudit: boolean;
  /** Frontier Trajectory Trust Gate：缺省关；开启后在发布 achieved 前跨 Task State/Narrative/Evidence/Final-State 对账 */
  autonomyTrajectoryTrustGate: boolean;
  /** Frontier Evidence Graph Persistence：缺省关；开启后原子保存/恢复证据图，不改变完成裁决 */
  autonomyEvidenceGraphPersistence: boolean;
  /** Evidence Graph 快照路径；空 = 不持久化 */
  autonomyEvidenceGraphPath: string;
  /** Frontier Predictive Planner：缺省关；开启后仅在策略多候选内进行有界 beam search，不发明动作或绕过安全门 */
  autonomyPredictivePlanner: boolean;
  /** Predictive Planner 最大搜索深度（1..5），默认 3 */
  autonomyPredictiveMaxDepth: number;
  /** Predictive Planner beam width（1..8），默认 4 */
  autonomyPredictiveBeamWidth: number;
  /** Frontier Predictive Residual ROI：缺省关；将模型支持的预测残差转为下一趟主动观察优先级，不把预测当事实 */
  autonomyPredictiveResidualRoi: boolean;
  /** Frontier Predictive Outcome：缺省关；对账模型支持的预测与真实派发/下一帧，只输出校准摘要 */
  autonomyPredictiveOutcome: boolean;
  /** Frontier Predictive Calibration Feedback：缺省关；用已观察校准调节后续 Planner 世界模型权重 */
  autonomyPredictiveCalibrationFeedback: boolean;
  /** Frontier Anticipatory Policy Tree：缺省关；把预测计划的下一步编译为一次性、身份绑定的免模型续接 */
  autonomyAnticipatoryPolicyTree: boolean;
  /** Frontier speculative execution sidecar. Default off and requires a host-owned COW runner. */
  autonomySpeculativeExecution: boolean;
  /** Frontier Native Typed Loop：缺省关；开启后记录显式相位/预算/不变量，不改变既有闭环裁决 */
  autonomyNativeLoop: boolean;
  /** Frontier Verifier Ensemble：缺省关；开启后要求独立终局观察并让可信过程失败否决完成 */
  autonomyVerifierEnsemble: boolean;
  /** Frontier Task State Ledger：缺省关；开启后记录长程约束/判据/动作/终局状态，不改变完成裁决 */
  autonomyTaskStateLedger: boolean;
  /** Frontier Task State Persistence：缺省关；开启后原子保存/恢复任务状态，仅显式续跑消费 */
  autonomyTaskStatePersistence: boolean;
  /** Task State 快照路径；空 = 不持久化 */
  autonomyTaskStatePath: string;
  /** Frontier Task State Evidence：缺省关；将 Task State 因果投影到 Evidence Graph，不改变完成裁决 */
  autonomyTaskStateEvidence: boolean;
  /** Frontier Behavior Narrative：缺省关；开启后在 autonomous_run 锚点返回有界、秘密安全的轨迹叙事 */
  autonomyBehaviorNarrative: boolean;
  /** Frontier Continuation Carriers：缺省关；开启后维护证据绑定的长程可复用进展上下文，不改变动作或完成裁决 */
  autonomyContinuationCarriers: boolean;
  /** Frontier Continuation Compaction Integrity Gate：缺省关；critical 失败在 policy/物理派发前 fail-closed */
  autonomyContinuationCompaction: boolean;
  /** Frontier Claim Support Gate：缺省关；met criterion 缺精确证据支持时否决 achieved */
  autonomyClaimSupportGate: boolean;
  /** Frontier Workflow Stage Graph：缺省关；开启后维护显式阶段依赖与证据绑定进展，不改变动作或完成裁决 */
  autonomyWorkflowStages: boolean;
  /** Frontier Workflow Stage Recovery：缺省关；开启后按宿主 recoveryActions 恢复 stale 阶段，不绕过安全门 */
  autonomyWorkflowStageRecovery: boolean;
  /** Frontier Transactional Commit Contracts：缺省关；开启后校验版本绑定 precondition/postcondition/read-back，不改变安全门或完成 oracle */
  autonomyCommitContracts: boolean;
  /** Frontier Commit Contract Evidence：缺省关；开启后把提交契约 intent/boundary/read-back 投影为 Evidence Graph 观察节点 */
  autonomyCommitContractEvidence: boolean;
  /** Frontier Decision-Sufficient State：缺省关；开启后在物理派发前确定性评估宿主声明的跨步授权状态 */
  autonomyDecisionState: boolean;
  /** Frontier EODA Pending-Action Ledger：缺省关；开启后记录 O/proposal/D/A 并在派发前消费宿主可信时序建议 */
  autonomyEodaLedger: boolean;
  /** Frontier Afterglow/VEP Gate：缺省关；开启后在破坏性自主动作物理派发前要求宿主校准的视觉证据持久性证据 */
  autonomyVepGate: boolean;
  /** Frontier Semantic Update Arbitration：缺省关；开启后在整批语义更新应用前仲裁冲突、重复与依赖顺序，冲突零派发 */
  autonomySemanticUpdateArbitration: boolean;
  /** Frontier Memory Provenance Gate：缺省关；开启后拒绝由外部/未知谱系记忆支撑的敏感点击，benign 召回保持可用 */
  autonomyMemoryProvenance: boolean;
  /** Frontier Skill Memory Provenance Gate：缺省关；开启后拒绝由外部/未知谱系技能支撑的敏感宏动作，benign 技能保持可用 */
  autonomySkillProvenance: boolean;
  /** Frontier Journal Replay Provenance Gate：缺省关；开启后拒绝由外部/未知谱系 journal 区间支撑的敏感重放，benign 重放保持可用 */
  autonomyReplayProvenance: boolean;
  /** Frontier Observation Action Ledger：缺省关；开启后记录观察动作因果/成本/帧新颖性，不改变完成裁决 */
  autonomyObservationActionLedger: boolean;
  /** Frontier Observation Action Evidence：缺省关；开启后把观察账本投影为 Evidence Graph 因果节点 */
  autonomyObservationActionEvidence: boolean;
  /** Frontier Observation Action Persistence：缺省关；开启后原子保存/显式续跑恢复观察账本 */
  autonomyObservationActionPersistence: boolean;
  /** Observation Action 快照路径；空 = 不持久化 */
  autonomyObservationActionPath: string;
  /** Frontier Observation Action Budget：缺省关；开启后限制观察动作数量/时长/连续无增益并升级 */
  autonomyObservationActionBudget: boolean;
  /** 观察动作预算：每 run 最大观察动作数（1..64；缺省 6，仅总闸开启时消费） */
  autonomyObservationActionMaxActions: number;
  /** 观察动作预算：首个观察动作开始后的窗口上限毫秒（1..600000；缺省 12000） */
  autonomyObservationActionMaxMs: number;
  /** 观察动作预算：连续无增益上限（1..16；缺省 3） */
  autonomyObservationActionMaxNoGain: number;
  /** Frontier Observation Zoom：缺省关；开启后注入零物理派发的 ROI 观察端口 */
  autonomyObservationZoomInspect: boolean;
  /** Frontier Observation Window Switch：缺省关；开启后注入同 surface 的精确窗口 ID 切换端口 */
  autonomyObservationWindowSwitch: boolean;
  /** Frontier Hybrid Capability Router：缺省关；开启后在 GUI/CDP/文件等现有能力间做确定性安全路由 */
  autonomyCapabilityRouter: boolean;
  /** Frontier Interface Repository：缺省关；开启后为能力路由提供版本化、可回滚的接口元数据 */
  autonomyInterfaceRepository: boolean;
  /** Frontier MCP Autonomy Execution：缺省关；开启后仅接受宿主显式注入的 trusted MCP execution port，不自动构造 transport/observer/凭据 */
  autonomyMcpExecution: boolean;
  /** Frontier CLI Autonomy Execution：缺省关；开启后仅接受宿主显式注入的 trusted CLI execution port，不自动构造进程/observer/凭据 */
  autonomyCliExecution: boolean;
  /** Frontier Recovery Gate：缺省关；开启后续跑派发前读取 durable recovery，危险/完整性未知 fail-closed */
  autonomyRecoveryGate: boolean;
  /** Frontier Cross-Platform Runtime：缺省关；开启后按 health 画像在物理派发前校验 surface/window/平台语义 */
  physicalRuntimeProfile: boolean;
  /** Frontier Runtime Surface Director：缺省关；开启后自主环固定单一 surface 并同源感知/派发/取证 */
  autonomySurfaceDirector: boolean;
  /** Surface Director 的显式目标；空 = 自动 host，android:<serial> 必须显式指定 */
  autonomySurface: string;
  /** Frontier Full Action Spine Lifecycle：缺省关；开启后物理动作走显式相位/边界/恰好一次结算 runner */
  actionSpineLifecycle: boolean;
  /** Frontier Action Lifecycle Audit：缺省关；开启后每个 lifecycle 恰好写一条脱敏 ACTION_LIFECYCLE journal marker */
  actionSpineLifecycleAudit: boolean;
  /** Frontier Durable Action Lifecycle：缺省关；开启后同步 WAL 记录 intent/boundary/settlement，磁盘缺席 fail-closed */
  actionSpineLifecycleDurable: boolean;
  /** Frontier Durable Input Hold：缺省关；开启后跨调用 hold/release 租约写同步 WAL，需 lifecycle+durable */
  actionSpineInputHoldLifecycle: boolean;
  /** Durable WAL 文件级 fsync；缺省关，仅 durable lifecycle 开启时生效 */
  actionSpineLifecycleDurableFsync: boolean;
  /** Durable WAL 同机单写者租约与启动接管；缺省关，仅 durable lifecycle 开启时生效 */
  actionSpineLifecycleDurableSingleWriter: boolean;
  /** 允许对 PID 已死亡且超龄的 WAL 锁执行 token 隔离式 stale recovery；缺省关 */
  actionSpineLifecycleDurableStaleRecovery: boolean;
  /** Frontier Compensation Lifecycle：缺省关；开启后观察既有 reversalEscrow 补偿并写脱敏 ACTION_COMPENSATION marker */
  actionSpineCompensationLifecycle: boolean;
  /** 补偿生命周期可选等待上限（0..5000ms）；0 保持非阻塞旧语义 */
  actionSpineCompensationWaitMs: number;
  /** 自主环单轮步数上限（环保险丝与宪法步数硬顶同源此值），默认 24 */
  autonomyMaxSteps: number;
  /** 自主环单轮时长预算（秒），默认 300 */
  autonomyTimeBudgetSec: number;
  /** 允许不经审批自主执行的风险分层（CSV，取值 benign/sensitive；destructive 为宪法硬法恒审批），默认 'benign' */
  autonomyAllowTiers: string;
  /** 元素匹配低置信或候选并列时是否咨询云脑仲裁（PolicyEngine 的不确定即咨询开关），默认 true */
  autonomyVlmWhenUncertain: boolean;
  /** 自主宪法追加危险词（CSV，追加进目标/标签/参数的扫描词表；空 = 不追加） */
  autonomyForbiddenKeywords: string;
  /** 自主环断点续跑落盘路径（追加式 JSONL：begin/step/finish 事件行，重载时重放铸态）；空 = 仅内存态不落盘（纪元 Σ-3） */
  autonomyTracePath: string;
  /** 宿主可信的独立终局检查 JSON 路径；按 goal/successCriteria 精确绑定，支持文件/目录/Office 与 Windows 进程/窗口/注册表；空 = 保持旧 OCR 契约 */
  finalStateChecksPath: string;
  /** 授权外部语义入站目录；仅读取普通 .json 签名信封，空 = 关（默认零行为） */
  autonomySemanticInboxDir: string;
  /** 入站 HMAC 密钥所在环境变量名；密钥必须是 64 位 hex，绝不写入配置正文 */
  autonomySemanticInboxKeyEnv: string;
  /** 入站允许来源 CSV（大小写不敏感）；空 = 配置不完整时 fail-closed */
  autonomySemanticInboxSources: string;
  /** 授权外部语义更新 HTTPS 拉取端点；空 = 关，只允许 TLS 且禁止 URL 凭据/片段 */
  autonomySemanticHttpUrl: string;
  /** HTTPS 请求与消息 HMAC 密钥所在环境变量名；密钥必须是 64 位 hex，绝不写入配置正文 */
  autonomySemanticHttpKeyEnv: string;
  /** HTTPS 消息允许来源 CSV；空 = HTTP 配置不完整时 fail-closed */
  autonomySemanticHttpSources: string;
  /** HTTPS 消息确认收据根目录；业务落账成功后写入，跨重启抑制已确认消息 */
  autonomySemanticHttpReceiptDir: string;
  /** HTTPS 拉取总超时（毫秒，含响应体读取），默认 5000 */
  autonomySemanticHttpTimeoutMs: number;
  /** IMAP 语义邮件主机；空 = 关，强制隐式 TLS 与系统 CA/hostname 校验 */
  autonomySemanticImapHost: string;
  /** IMAP TLS 端口，默认 993；任何端口均不走明文降级 */
  autonomySemanticImapPort: number;
  /** 只读选择的 IMAP 邮箱，拒绝控制字符 */
  autonomySemanticImapMailbox: string;
  /** IMAP LOGIN 用户名环境变量名；配置正文不存用户名 */
  autonomySemanticImapUserEnv: string;
  /** IMAP LOGIN 密码环境变量名；配置正文不存密码 */
  autonomySemanticImapPassEnv: string;
  /** 语义信封 HMAC 密钥环境变量名；密钥必须是 64 位 hex */
  autonomySemanticImapKeyEnv: string;
  /** IMAP 消息允许来源 CSV；空 = 配置不完整时 fail-closed */
  autonomySemanticImapSources: string;
  /** 可选 From addr-spec CSV；显示名不作为身份，空 = 无附加发件人过滤 */
  autonomySemanticImapSenders: string;
  /** IMAP 确认收据根目录；未确认 UNSEEN 邮件跨轮次/重启重投 */
  autonomySemanticImapReceiptDir: string;
  /** IMAP 拉取总超时（毫秒，含 TLS/命令/有界正文读取），默认 5000 */
  autonomySemanticImapTimeoutMs: number;
  /** 单轮最多 FETCH 的 UNSEEN UID 数，范围 1..256 */
  autonomySemanticImapMaxMessages: number;
  /** 单封 RFC822 原文字节上限，默认 65536 */
  autonomySemanticImapMaxMessageBytes: number;
  // ─── 纪元 Ξ（Ξ-A 进化存档与进化编排）───
  /** 内核进化成果存档路径（JSON，tmp+rename 原子写）：值/证据计数/代际跨会话交棒（启动复载、卸载与进化后落盘）；空 = 仅内存不落盘 */
  kernelStatePath: string;
  /** 生产进化总开关：true 时用户消息钩子按节流窗驱动内核校准器 tick；false（缺省）= 只记账不进化，零行为变化 */
  kernelEvolutionEnabled: boolean;
  // ─── 地基速修（P1）：IO 排队超时 + 系统级热键黑名单 ───
  /** ioMutex 单次物理 IO 排队/执行超时（ms）：过期的排队输入会被移除，执行中的操作持锁直至结束，0 关闭 IO 计时 */
  ioTimeoutMs: number;
  minStepIntervalMs: number;
  /** 系统级热键黑名单（CSV，键名小写）：press_hotkey 命中即拒绝（Alt+F4 关窗、Meta/Win 唤起系统壳层、Ctrl+Shift+Esc 任务管理器、Alt+Space 窗口系统菜单等逃逸动作——ΤΕΛ-8c/D-G30：后两键已入缺省串） */
  hotkeyBlacklist: string;
  // ─── 纪元 Ρ（双钥公证锁）：不可逆动作的多通道语义公证 ───
  /** 不可逆动作放行前要求多通道语义公证：OCR 实读文字 + 白盒控件名 + 模型自述，任一通道见危险即拦（fail-heavy） */
  enableNotarizationLock: boolean;
  /** 语义握手：点击落点 OCR 实读标签须与模型描述相符，不符 ⇒ 拒绝并要求重新描述（防注入谎报目标） */
  notarySemanticHandshake: boolean;
  // ─── 纪元 Γ（注视经济）：中央凹加权编码 ───
  /** 中央凹加权编码：中央区原生分辨率、外围降采样，单位 VLM token 信息增益最大化；false（缺省）= 均质编码（旧行为） */
  foveatedEncoding: boolean;
  /** 中央凹区域边长占编码图比例（0~1，方窗），缺省 0.5 */
  foveaSize: number;
  /** 外围降采样因子（>1，外围按此倍数缩小再放大回拼），缺省 2 */
  foveaPeripheryScale: number;
  // ─── 纪元 Υ（认知睡眠周期）：离线整合六幕剧 ───
  /** 启用认知睡眠周期：会话结束时离线执行 回放→蒸馏→免疫→校准→审计→晨报 六幕（全程零网络、幂等水位线） */
  enableSleepCycle: boolean;
  /** 睡眠水位线与晨报 JSONL 落盘路径；空 = 仅内存（跨进程幂等性随之失效） */
  sleepTracePath: string;
  // ─── 纪元 Η（认识论闭环）：校准弃权闸门 ───
  /** 自主环认识论闸门：constitution 之前以校准置信×错误代价裁决 proceed/ask_human/abort（agent 在数学上该问人的时刻问人） */
  enableEpistemicGate: boolean;
  // ─── 纪元 Κ（惊异课程）：生产惊异谱驱动训练课程 ───
  /** 启用惊异课程：gym 世界生成按生产端 worldModel 惊异谱加权采样（P(world) ∝ exp(β·surprise)）；false（缺省）= 均匀（旧行为） */
  curriculumEnabled: boolean;
  /** 惊异课程温度系数 β：越大越集中于高惊异场景；缺省 1.0 */
  curriculumBeta: number;
  // ─── 纪元 Π（行为公证账本）：可对外公证的执行证据 ───
  /** RFC 3161 时间戳服务端点（TSA URL）；空 = 仅本地时间锚（诚实标注 source:'local'，零网络） */
  notaryEndpoint: string;
  /** 锚记录 JSONL 落盘路径（追加式，断行容忍）；空 = 仅内存（跨进程锚链丢失） */
  notaryTracePath: string;
  /** 卸载时自动为 journal 铸一次锚（链尖+MMR 根+时间戳）；false（缺省）= 仅经 quality_checkup 的 notarize 动作手动公证 */
  notaryAutoAnchor: boolean;
  // ─── 纪元 Μ（万脑联邦进化）：认知器官参数的隐私保护联邦 ───
  /** 联邦聚合端点；空 = 零网络（本地铸摘要/合并/应用依然全功能，供多进程与测试用） */
  federationEndpoint: string;
  /** 联邦摘要差分隐私 ε（Laplace 计数噪声；与群体经验结晶同默认 1）。ΤΕΛ-8b：合法域 (0, 总预算] 单源对接 federation 的 validFederationEpsilon/PRIVACY_BUDGET_EPSILON_TOTAL——config 层前置拒域外值（装载期 fail-loud），federation 侧（ΠΑΝ-70）照旧 fail-closed，两处同律不漂移 */
  federationEpsilon: number;
  /** 单 key 远端证据占本地账本的比例上限（0~1）：防远端洪泛主导本地校准；0.5 = 至多对半掺入 */
  federationMaxRemoteShare: number;
  // ─── 纪元 Ι（自我模型）：经验胜任度后验 ───
  /** 启用自我模型：按（动作类×场景桶）维护衰减 Beta 胜任度后验（被动记账；供认识论闸门与自省消费） */
  enableSelfModel: boolean;
  /** 自我模型参与认识论闸门的最小证据量：n 低于此值不掺入（诚实冷启动，不伪造经验） */
  selfModelMinEvidence: number;
  /** 自我模型记忆半衰期（小时）：旧战绩指数衰减，默认 168（一周） */
  selfModelHalfLifeH: number;
  // ─── 纪元 Τ（干预即教育）：审批事件蒸馏 ───
  /** 启用干预即教育：验收式消费成功的审批强化技能信任、被拒审批喂失败记忆（绝不记录凭据内容，只记动作形状与屏幕指纹） */
  enableDemonstrations: boolean;
  // ─── 纪元 Ε（预言引擎）：动作前预言、动作后审计 ───
  /** 启用预言引擎：自主环动作执行前经世界模型铸预言（期望屏型/期望效果），执行后对账记惊异——纯审计旁路，绝不阻断动作 */
  enableProphecy: boolean;
  // ─── 纪元 Β（反驳法院）：不可逆动作的跨模型对抗核验 ───
  /** 启用反驳法院：危险动作派发前请第二颗脑尝试反驳「目标=描述」——分歧即拦（≥2 颗脑配置才激活；单脑诚实缺席零行为） */
  enableRefuteCourt: boolean;
  // ─── 纪元 Ν（探索经济学）：探针的信息经济学 ───
  /** 启用探索经济学：交互性探针通道排序按学习到的「比特/成本」后验择优（记忆判决统计驱动；关 = 固定三通道降序旧行为） */
  enableProbeEconomy: boolean;
  // ─── 纪元 W1/W2（执行层四连改 · 集成接线）：autonomyW1 组字段 ───
  /** W2-0：执行层四连改接线总开关（buildAutonomyStack 注入 probe/focus；探针只在物理服务已存活时点亮，绝不主动拉起） */
  autonomyW1Exec: boolean;
  /** W1-1（A2）：动作点 ROI 半径（像素 —— 按捕获图短边归一），缺省 128 */
  autonomyW1RoiRadiusPx: number;
  /** W1-1（A2）：ROI 区域指纹判「变」的汉明阈值（距离 > 此值即变），缺省 2 */
  autonomyW1RoiHammingTolerance: number;
  /** W1-1（A3）：焦点短路半径（归一化距离 ≤ 此值即短路，免重复派发），缺省 0.01 */
  autonomyW1FocusShortcutRadius: number;
  /** W1-1（A4）：大框阈值（长边 ≥ 此值 ⇒ 词级质心落点），缺省 96 */
  autonomyW1LargeBboxPx: number;
  /** W1-1（A4）：小框阈值（短边 < 此值 ⇒ 落点向几何中心收缩），缺省 24 */
  autonomyW1SmallBboxPx: number;
  /** W1-1（A4）：小框收缩比（0.2 = 向中心收 20%），缺省 0.2 */
  autonomyW1SmallShrinkRatio: number;
  /** W1-1（A4）：词级元素面积上限（占目标框面积比 —— 超过视为目标自身），缺省 0.6 */
  autonomyW1WordMaxAreaRatio: number;
  /** W1-1（A4）：网格重试上限（3×3 去中心 = 最多 8 邻位；0 = 关闭网格重试），缺省 8 */
  autonomyW1ClickRetryMax: number;
  /** W1-1（A4）：网格步长（目标框短边比例），缺省 0.25 */
  autonomyW1GridStepRatio: number;
  /** W1-1（A4）：网格步长下限（像素），缺省 4 */
  autonomyW1GridStepMinPx: number;
  /** W1-1（A4）：网格步长上限（像素），缺省 40 */
  autonomyW1GridStepMaxPx: number;
  /** W1-1（A5）：稳态门轮询间隔（毫秒），缺省 150 */
  autonomyW1SteadyPollMs: number;
  /** W1-1（A5）：稳态门强制放行超时（毫秒，超时记 degraded），缺省 2000 */
  autonomyW1SteadyTimeoutMs: number;
  /** W1-1（A5）：稳态汉明阈值（连续两帧距离 ≤ 此值判稳），缺省 2 */
  autonomyW1SteadyHamming: number;
  /** W1-1（A5）：行亮度网格（frameRowmeans 的 grid 参数），缺省 64 */
  autonomyW1RowMeansGrid: number;
  /** W1-1（A5）：行位移搜索窗（estimateRowShift 的 searchRange），缺省 16 */
  autonomyW1RowShiftSearchRange: number;
  /** W2-0：免看门控（C1）接线开关 —— buildAutonomyStack 注入本地 frameHash 端口（capture→dhash 轻实现，失败返回 null ⇒ 门控诚实降级照旧感知） */
  autonomyW1FrameGate: boolean;
  /** W1-3（C1）：门控 dHash 汉明容差（与 worldSnapshot 缺省 3 同律），缺省 3 */
  autonomyW1GateHammingTolerance: number;
  /** W1-3（C1）：wait 值守轮询间隔毫秒，缺省 250 */
  autonomyW1GatePollIntervalMs: number;
  /** W1-3（C1）：wait 值守上限毫秒（到顶仍未变 ⇒ 轻量观察推进循环），缺省 2000 */
  autonomyW1GatePollMaxMs: number;
  /** W1-3（C1）：连续跳过上限（到顶强制一次完整感知），缺省 1 */
  autonomyW1GateMaxConsecutiveSkips: number;
  /** W1-8（P3）：Zoom 复核 verifyClient 接线开关（入册内核注册表 grounding.verifyZoom；关 ⇒ 触发事件 port-absent 放行原值），缺省开 */
  vlmZoomVerify: boolean;
  /** Grounding Spine：允许在候选标签缺失/歧义/低置信时追加有界 ROI 主动感知；缺省关保持单趟行为 */
  vlmActivePerception: boolean;
  /** Grounding Spine：主动感知最大趟数（1..3；缺省 2，仅 vlmActivePerception 开启时消费） */
  vlmActiveMaxPasses: number;
  /** Frontier Active ROI Planner：缺省关；开启后按信息增益共享多目标裁剪，仅 vlmActivePerception 生效 */
  vlmActiveRoiPlanner: boolean;
  /** Frontier FoveaFocus：缺省关；开启后按坐标簇密度 warp 做宽度搜索与一致性门控深度精炼，仅 vlmActivePerception 生效 */
  vlmFoveaFocus: boolean;
  /** Frontier FoveaFocus 跨帧 prior：缺省关；仅在主动感知与 FoveaFocus 开启时绑定候选、尺寸与窗口坐标域 */
  vlmFoveaFocusCrossFrame: boolean;
  /** Grounding Spine 保守主动感知合并：缺省关；同标签 secondary 仅在置信度显著提高或唯一本地框验证时替换 primary */
  vlmConservativeActiveMerge: boolean;
  /** Grounding Spine 候选约束：缺省关；开启后在本地精炼前按规范化候选标签精确过滤，raw VLM 证据仍独立保留 */
  vlmCandidateScoped: boolean;
  /** Grounding Spine 显式候选别名 JSON；空 = 旧精确匹配，非法值 fail-soft */
  vlmCandidateAliases: string;
  /** Grounding Spine 重复 canonical 候选合并：缺省关；仅在显式别名生效时对唯一 UIA 框合并重复检测 */
  vlmCandidateAliasDuplicateConsolidation: boolean;
  /** Grounding Spine 本地精炼充分性早停：缺省关；开启且主动感知开启时，候选检测与本地框均唯一则跳过冗余 ROI 趟次 */
  vlmLocalRefinementSufficiency: boolean;
  /** Local Grounding Sufficiency：缺省关；exact-window UIA 唯一完整覆盖候选时跳过初始 VLM grounding */
  vlmLocalGroundingSufficiency: boolean;
  /** Grounding Spine OCR 精确标签几何锚：缺省关；开启后允许无交互角色 OCR 词在唯一标签匹配时修正 VLM 框 */
  vlmOcrAnchorRefinement: boolean;
  /** W1-7（P4）：SoM 稀疏标记预算（Top-K 上限）；0（缺省）= 全量标注（关闭 —— 稀疏会改变既有标注输出面，证据链未跑满前不翻转默认） */
  somSparseBudget: number;
  /** W2-8（C2）：成本级联路由的 tier 标注表（CSV "id=tier"，如 "ollama=cheap,siliconflow=cheap"；tier ∈ cheap|primary）；空（缺省）⇒ 池内无 cheap 档 ⇒ 级联恒弃权（零行为变化） */
  vlmProviderTiers: string;
  /** W2-8（C2）：级联便宜臂准入阈值（danger ≤ 此值才走便宜档）；缺省 0.35 + 保守静态因子（中危/新场景/中性置信 ⇒ danger 0.6）⇒ 级联弃权（失败安全：无证据不便宜） */
  vlmCascadeDangerMax: number;
  /** W2-5：恢复疗效账本 JSON 路径（原子 tmp+rename；启动复载 + 回合闭合自动落盘 + 卸载兜底落盘）；空（缺省）= 纯内存 */
  recoveryEfficacyPath: string;
  // ─── 纪元 W3（第三批器官 · W4-0 集成接线）───
  /** W4-0（C 接线）：启用探索前沿策略（W3-7 R2）—— buildAutonomyStack 铸 ExplorationLedger 注入 deps.exploration（恢复态升级分支的 UCB 择路 + 步落账回报）；false（缺省）= 端口缺席，升级路径逐字节旧路 */
  enableExploration: boolean;
  /** W4-0（C 接线）：探索账本独立持久化路径（JSON，tmp+fsync+rename 原子写，不碰 checkpoint）；空（缺省）= 纯内存（跨会话探索记忆失效，诚实降级） */
  explorationPersistPath: string;
  /** W4-0（B 接线）：启用活意图漂移的环内消费（W3-5 H2）—— driveLoop 每步以 stepIndex+最近校准熵经 createSteerSession 的 maybeCheckAndAsk 出题，出题 ⇒ steer-drift 升级提问；false（缺省）= 整段零执行（零回归红律） */
  autonomySteerEnabled: boolean;
  /** W4-0（G 接线）：start_complex_task 就绪层并行（W3-4 G2）—— RunOrchestratorOptions.parallel 透传（Kahn 就绪层 ≥2 无依赖子任务 + 团队余量双条件才实际并行）；false（缺省）= 串行脊梁逐字节旧路 */
  orchestratorParallel: boolean;
  // ─── 纪元 W4（第四批器官 · W5-0 集成接线）───
  /** W5-0（C 接线 · W4-3 S5）：可逆性分道派发 —— click/type/drag 派发前 classify → dispatchLaneFor 三路（reversible 快道 / compensable 托管道 / irreversible 交还人类）；未知语义交回既有危险词闸门；false（缺省）= 逐字节旧路 */
  enableReversibilityLanes: boolean;
  /** W5-0（D 接线 · W4-7 G5）：步数拍卖市场 —— maxSteps 变共享池每 K 步重拍卖（证据端口从经验晶体按出生场景指纹聚合）；false（缺省）= 各代理独立预算逐字节旧路 */
  enableStepAuction: boolean;
  /** W5-0（D 接线）：拍卖外注总预算（步）；0（缺省）= 名册推导（Σ maxSteps，与现状总额等价） */
  stepAuctionBudget: number;
  // ─── ΤΕΛ-8a（沙箱栈专属开关 · D-G16① 收口）───
  /**
   * 沙箱栈（排练→固化→重放演武场：rehearse_chain / recall_muscle / replay_on_host /
   * verify_sandbox_log 四工具 + 三条事件接线 + sandboxLog 账本落盘）的组合根装配开关。
   * **三态语义**（本字段刻意不设 schema 缺省值，undefined 穿透供组合根判别）：
   *   · 未设置（缺省）⇒ 跟随旧门控 autonomyEnabled 回退 —— F2-3 以 autonomyEnabled
   *     权宜门控 applySandboxStack（当时 config.ts 非其领地，D-G16① 移交本开关）；
   *     落地后兼容律保持：autonomyEnabled=true 且未设本开关的既有部署，沙箱挂线
   *     行为逐字节不变；
   *   · 显式 true ⇒ 独立点亮（无需开自主环 —— 沙箱是自主环 perceive→execute→verify
   *     的技能演练工位，但演武工具与事件接线可独立于 autonomous_run 使用）；
   *   · 显式 false ⇒ 独立关闭（autonomyEnabled=true 也不再挂线 —— 显式设置优先）。
   * 「缺省关零回归」论证：缺省部署（autonomyEnabled=false 缺省 + 本开关未设）门控
   * 求值 false ⇒ 沙箱零挂线、零事件接线、零磁盘写，与接线前逐字节等价。
   */
  enableSandboxStack?: boolean;
  // ─── ΑΝΒ-7（考核纪律 · 决策 D9 升维）：宿主工具面 fail-closed 事前拦截 ───
  /**
   * 【风险开关，缺省 false】考核纪律接线：true 时经宿主 `ctx.tools.guard()` 通道
   * 注册全局工具守卫（R3-4 §3c 实证通道）—— 只放行本插件全部工具（50 件闭集，
   * 与 bench/anti-cheat.mjs PLUGIN_TOOL_NAMES 单源同锁）+ 宿主会话/元类只读控制面
   * （host-meta / host-job：ask_user_question、job_* 等「session 类」）；宿主 shell /
   * 文件读写 / 代码执行（run_code）及未知工具**一律事前拒**（fail-closed —— 只挡
   * 白名单外，不挡内，D9 选项 C 语义）。通道缺席（宿主无 guard 面）⇒ 诚实降级 log
   * 一行，绝不抛；执法回落到提示词纪律 + anti-cheat 事后检测。
   *
   * **启用即改变宿主会话行为**（该会话内宿主原生工具面被禁用）—— 启用前过
   * 联席评审检查单（回归面/安全评审/主人背书）：
   * C:\2\.survey\practice\ANAB-7-review.md（D8-B 宿主侧自动应答器同框架合并评审）。
   * 缺省 false = 零行为变化（本字段接线成品见 src/guards/hostToolPolicy.ts）。
   */
  benchDiscipline: boolean;
  /**
   * R28（工具面 token 经济 · r27 实录立法）：宿主工具面节食（diet）—— 每个
   * agent/created 时经该 agent 的 ctx.tools.restrict({deny}) 把**非 session 类**
   * 宿主工具从模型视野摘除（keep 集 = host-meta/host-job 控制面 ∪ 插件闭集，
   * 与 benchDiscipline 的放行面单源）。动机：r27 实录 ~76 工具面 ≈ 76,441 字符
   * 定义/拨（≈21.8K tokens，TTFT+配额双损）且 swarm_report 出现在桌面任务里
   * 正是 76 工具面的注意税。限制 agent 作用域内生效、随 agent 释放自动回收；
   * listener 全体 fail-soft（agent/created 是 serial 分发，listener 抛会否决
   * agent 创建 —— 本接线任何故障只降级不抛）；宿主 build 名册漂移经
   * probe-parse→roster 双臂诚实降级。缺省 false = 零行为变化（接线成品见
   * src/guards/hostToolPolicy.ts wireBenchToolDiet）。
   */
  benchToolDiet: boolean;
}

export const Config: Schema<Config> = Schema.object({
  // ΠΑΝ-105：数值字段全量加域（bNum(min,max) —— 域表与立法注释见文件头）
  mouseSpeed: bNum(1, 600_000).default(1500).description('nut-js mouseSpeed(ms), larger = more human-like'),
  compressWidth: bNum(320, 7680).default(1440).description('Screenshot resize width in px'),
  jpegQuality: bNum(1, 100).default(75).description('JPEG quality 0-100'),
  gridDivisions: bNum(0, 64).default(10).description('SoM grid divisions per axis, 0 disables'),
  maxImageCount: bNum(1, 32).default(3).description('Sliding-window: max real images kept in context'),
  maxConsecutiveFailures: bNum(1, 100).default(3).description('Circuit breaker threshold'),
  maxTextLength: bNum(1, 100_000).default(1000).description('Max chars per type_text call'),
  enableElementIdMode: Schema.boolean().default(false).description('Enable element-ID addressing (needs accessibility provider)'),
  localVisionApi: Schema.string().default('').description('Local box-list service or UI-Venus point server at http://127.0.0.1:PORT/v1/chat/completions. Empty disables local vision.'),
  verifyActions: Schema.boolean().default(true).description('dHash before/after effect verification'),
  actionSettleMs: bNum(0, 60_000).default(400).description('Wait ms after action before after-hash'),
  noopSimilarityThreshold: bNum(0, 1).default(0.97).description('Similarity above this = likely no-op'),
  autoRemember: Schema.boolean().default(true).description('Auto-save verified clicks to UI memory'),
  enableUIMemory: Schema.boolean().default(true).description('Enable remember_ui / recall_ui tools'),
  uiMemoryCapacity: bNum(1, 100_000).default(200).description('UI memory capacity'),
  enableJournal: Schema.boolean().default(true).description('Enable action journal & replay'),
  journalPath: Schema.string().default('').description('JSONL journal path, empty = memory only'),
  replayMaxSteps: bNum(1, 10_000).default(100).description('Max steps per replay'),
  dryRun: Schema.boolean().default(false).description('Dry-run: log actions without executing'),
  stableScreenDistance: bNum(0, 64).default(3).description('Change-gate: dHash distance <= this = screen unchanged'),
  adaptiveSettle: Schema.boolean().default(true).description('Poll until screen settles before verifying effects'),
  regionVerifyRadius: bNum(0, 0.5).default(0.15).description('Region-verify radius as screen fraction; 0 = off'),
  focusMaxAgeMs: bNum(0, 3_600_000).default(30000).description('Focus validity window for region verification'),
  // ΑΝΒ-4（D5-C 能力腿）：缺省 true —— read_text/find_text 部署首日即在场（部署陷阱
  // 根除；本地推理零 API 成本；缺席披露制度见文件尾 CONFIG_GATED_TOOLS 册）
  enableOcr: Schema.boolean().default(true).description('Enable local OCR (read_text/find_text + semantic verification). Default ON since ANB-4: pure local capability, zero API cost — the old default-off made read_text/find_text unreachable on day one with zero warning; set false to opt out'),
  // 融合：保留远程"缺省开"修复，语言默认取本地 'auto'（OS locale 解析，中文系统自动 chi_sim+eng）
  ocrLang: Schema.string().default('auto').description(
    "OCR language: 'auto' (default, resolves via OS locale — zh* => chi_sim+eng, else eng), or explicit e.g. eng / chi_sim+eng"),
  typeFocusGuard: Schema.boolean().default(true).description('R2-3 type_text pre-focus guard: before typing, read the foreground window title; if it matches the host-window markers, auto refocus the last switched target window, and fail honestly (never type) when refocus is impossible — prevents typing into the agent host chat box (next-turn prompt pollution)'),
  clickFocusGuard: Schema.boolean().default(true).description('D-G56 click pre-focus guard: before host mouse dispatch, require the foreground window title to match the latest screenshot or switched target; fail closed when focus is unreadable, the host is foreground, or the target changed'),
  hostWindowMarkersCsv: Schema.string().default('dsh,deepseek harness').description('R2-3 host-window markers (CSV, case-insensitive substring against the foreground title); empty = built-in defaults. Override when the host build renames its window'),
  enableInteractivityProbe: Schema.boolean().default(true).description('Hover-probe OCR hits (cursor shape + hover repaint) so conversation text is never mistaken for a clickable entry'),
  probeDwellMs: bNum(1, 10_000).default(350).description('Probe hover dwell in ms'),
  probeRegionRadius: bNum(0.001, 0.5).default(0.06).description('Probe region-hash radius as screen fraction'),
  probeRepaintThreshold: bNum(0.5, 1).default(0.985).description('Region similarity below this during hover = repaint detected'),
  probeMaxTargets: bNum(0, 64).default(4).description('Max find_text hits probed per call'),
  enableProbeMemory: Schema.boolean().default(true).description('Memoize probe verdicts per scene fingerprint; repeat scenes reuse verdicts with zero experiments'),
  probeMemoryTtlMs: bNum(0, 86_400_000).default(300000).description('Probe-verdict memory TTL in ms'),
  probeMemoryCapacity: bNum(1, 100_000).default(128).description('Probe-verdict memory capacity (LRU)'),
  probeMemorySceneSimilarity: bNum(0, 1).default(0.9).description('Scene-fingerprint similarity required to recall a verdict'),
  probeRecallRadius: bNum(0.0001, 0.5).default(0.015).description('Normalized point-distance radius for verdict recall (OCR bbox jitter tolerance)'),
  enableOpenUrl: Schema.boolean().default(true).description('open_url tool: URL sensing (extract/normalize/scheme allowlist) + jump via the OS default browser'),
  enableSkillLibrary: Schema.boolean().default(true).description('Self-evolving skill library (induce/match/run)'),
  planBreadth: bNum(1, 4).default(1).description('Plan Best-of-N breadth for start_complex_task (1 = single-shot planning, no scoring; 2-4 = diversity-sampled candidates scored by step economy + skill coverage)'),
  planMaxReplans: bNum(0, 10).default(0).description('Bounded failure-conditioned replanning budget for start_complex_task (0 = legacy fail-fast; recommended <=2)'),
  skillAutoSelector: Schema.boolean().default(false).description('Auto-attach find_text selectors to described click steps when inducing skills (v2 re-anchoring; off = legacy absolute-coordinate macros)'),
  enableLessonWriter: Schema.boolean().default(false).description('Write a <=160-char evidence-cited lesson tip after each start_complex_task (Mobile-Agent-E tips layer; needs host LLM)'),
  enableScreenWatcher: Schema.boolean().default(false).description('Background screen watcher: push-based perception via /v1/wait_change (popup push, change events). Off = legacy pull-based sensing.'),
  enableWorkflowInduction: Schema.boolean().default(false).description('Induce a parameterized workflow pseudo-code (AWM-style) from successful task trajectories into the knowledge base workflow layer (needs host LLM).'),
  skillLibraryPath: Schema.string().default('').description('Skill library JSON path; empty = memory only. Set a path for cross-session learning'),
  autoInduceSkills: Schema.boolean().default(true).description('Auto-induce skills from successful complex tasks'),
  enableRiskGate: Schema.boolean().default(true).description('Risk gate: credentials are typed by the user, not the agent'),
  riskPatterns: Schema.string().default('password,passwd,密码,口令,验证码,verification code,2fa,otp,pin,secret,token,api key,私钥').description('Comma-separated risk keywords'),
  enableApprovalGate: Schema.boolean().default(true).description('Approval gate: irreversible actions need a one-shot token from request_approval'),
  dangerPatterns: Schema.string().default('send,发送,delete,删除,remove,移除,pay,支付,付款,buy,购买,checkout,结算,下单,submit order,提交订单,confirm,确认订单,format,格式化,erase,抹掉,uninstall,卸载,reset,重置,清空,withdraw,提现,transfer,转账').description('Comma-separated irreversible-action keywords triggering approval'),
  approvalTokenTtlMs: bNum(1000, 86_400_000).default(600000).description('Approval-token TTL (ms). ONE user consent covers the whole task retry window; each failed attempt re-arms it (capped at 3x TTL from mint)'),
  approvalMaxAttempts: bNum(1, 100).default(5).description('Max physical attempts per approval token: failed (unverified) clicks retry under the same consent without re-asking; beyond this a fresh approval is required'),
  // ─── W6R（安全收口）：危险令牌路径的验证旁路双重逃生门 ───
  allowUnverifiedDangerous: Schema.boolean().default(false).description('DANGEROUS (risk flag, default false): allow dangerous (approval-token / beginAttempt-consume) actions to dispatch when effect verification is unavailable (verifyActions=false), the grounding freshness probe is absent/failed, or the canary probe is absent/failed on a token-bearing call. false (default) = fail-closed at all three points. true = explicit escape hatch restoring degraded pass-through / legacy unverified-dispatch-consumed dialect (verification bypass additionally requires verifyActions=false — two explicit keys). Irreversible actions may then execute unverified — only for deployments that explicitly accept that risk.'),
  enableTelemetry: Schema.boolean().default(true).description('Telemetry: per-tool success/no-op rates, latency percentiles, memory hit rates'),
  checkpointPath: Schema.string().default('').description('Cognitive-state checkpoint JSON (atomic). Auto-restore on start, auto-save on unload. Empty = disabled'),
  // ─── 创世纪（B-5~B-8） ───
  visionApiTimeoutMs: bNum(100, 600_000).default(5000).description('Timeout (ms) for the local vision API. Fail fast instead of hanging the agent'),
  enableLegacySummary: Schema.boolean().default(true).description('OCR the evicted screenshot into a short text summary so old frames keep semantic content'),
  legacySummaryMaxChars: bNum(1, 10_000).default(200).description('Character budget for legacy summaries (prevents OCR text from flooding context)'),
  maxContextImageKb: bNum(1, 100_000).default(600).description('Hard budget (KB) for cumulative in-context image bytes; combined with maxImageCount'),
  popupKeywords: Schema.string().default('cookie,allow,accept,confirm,登录,订阅,update,install,allow notifications,trial,upgrade now,subscribe,accept all,agree').description('Comma-separated keywords: OCR hit in the center region confirms a popup semantically'),
  // ─── 认知升维（C-1~C-5） ───
  intentVerify: Schema.boolean().default(true).description('Intent-aware verification: actions may carry expected_effect; a physics rule engine then seeks evidence (no expectation = zero behavior change)'),
  physicsRules: Schema.string().default('').description('Comma-separated physics-rule kinds to enable (toggle_on,toggle_off,menu_expand,menu_collapse,scroll_content_up,scroll_content_down,input_focus); empty = all'),
  enableSemanticMatch: Schema.boolean().default(true).description('Semantic skill matching via zero-dependency subword-hash embeddings (zero-shot generalization)'),
  enableRecombination: Schema.boolean().default(true).description('Skill DNA recombination: synthesize new skills from gene segments when match_skill finds nothing'),
  salienceFocus: Schema.boolean().default(true).description('Cognitive-focus engine: salience-driven eviction + task-goal pinning (off = plain FIFO)'),
  pinBudget: bNum(0, 32).default(1).description('Max pinned screenshots (prevents pin-everything from breaking the dual budget)'),
  subconsciousCapacity: bNum(0, 4096).default(32).description('Subconscious pool capacity (evicted records compressed to (hash,gist) tuples); 0 disables flashback'),
  subconsciousMatchDistance: bNum(0, 64).default(6).description('Déjà-vu trigger threshold (dHash hamming distance) for subconscious flashback'),
  swarmEndpoint: Schema.string().default('').description('Swarm-intelligence center endpoint; empty = zero network (local experience crystals still work)'),
  swarmSyncIntervalMs: bNum(1000, 86_400_000).default(300000).description('Swarm sync interval (ms); upload is async fire-and-forget, never blocks the hot path'),
  crystalCapacity: bNum(1, 100_000).default(500).description('Experience-crystal capacity (aggregated from the journal chain)'),
  // ─── 第四维（D-1） ───
  enableSubAgents: Schema.boolean().default(true).description('Multi-agent swarm: spawn role-based sub-agents via swarm_dispatch (one body, many minds)'),
  maxSubAgents: bNum(1, 64).default(3).description('Hard cap on concurrent sub-agents; excess spawn attempts are rejected'),
  agentRoundSteps: bNum(1, 10_000).default(10).description('Per-agent action-step budget reminder line (surface via swarm_dispatch status)'),
  // ─── 第四维（D-2） ───
  enableEnvironmentShaper: Schema.boolean().default(true).description('Environment shaping: reshape the workspace (raise/maximize/move/zoom) with a LIFO undo log; zero behavior when capability set is empty'),
  shaperPresets: Schema.string().default('').description('Workspace preset chain applied via shape_environment, e.g. "raise,maximize"; empty = none'),
  shaperAutoRestore: Schema.boolean().default(true).description('Auto restoreAll on unload — the power to change the world comes with the duty to restore it'),
  shaperAllowSystemWide: Schema.boolean().default(false).description('Gate for system-wide changes (set_contrast); disabled by default'),
  // ─── 第四维（D-3） ───
  enableQuantumSense: Schema.boolean().default(true).description('Quantum sensing: after N consecutive verified failures, enter superposition — whitebox annotations are burned into the screenshot, keeping the decision surface purely visual; zero behavior without a whitebox provider'),
  degradeAfterFailures: bNum(1, 1000).default(3).description('Consecutive verified-effect failures before degrading to superposition (hard evidence only)'),
  quantumRestoreOnSuccess: bNum(1, 1000).default(2).description('Consecutive verified successes in superposition before reverting to pure vision'),
  quantumMaxNodes: bNum(0, 500).default(30).description('Max whitebox annotation nodes per screenshot (token discipline)'),
  // ─── 第四维（D-4） ───
  enableQualityDoctor: Schema.boolean().default(true).description('Quality Doctor: immune system auditing code genes (iron laws) and causal-chain legality; diagnose is read-only, mechanical fixes need explicit authorization'),
  doctorRules: Schema.string().default('').description('Comma-separated rule-ID whitelist (empty = all rules active)'),
  doctorStrict: Schema.boolean().default(false).description('Strict mode: genesis violations surface loudly (CLI exit code 1); never throws'),
  doctorMemoryPath: Schema.string().default('doctor-memory.json').description('Evolution-memory file for lessons and baselines (developer asset, not runtime cognition)'),
  // ─── Φ 纪元（心智纪元） ───
  enableActionDynamics: Schema.boolean().default(true).description('Prefrontal preplay: online scene-type clustering + Jeffreys Beta posterior over (scene, action) outcomes; actions carry a transparent prior and transition surprise bits'),
  enableLimbicSystem: Schema.boolean().default(true).description('Limbic arousal: one global noisy-OR arousal scalar gain-schedules settle waits, region-verify radius and context pinning (arousal 0 = bit-for-bit legacy behavior)'),
  // ─── 纪元 Ω（GLM-5.3-Flash 云脑皮层） ───
  // W8-A2：配置档（含本字段）落盘归 cordis 宿主管辖，插件只读；插件侧密钥落盘唯一写点
  // vlm-connection.json 已走 src/filePerms.ts 加固 —— 详见上方 interface 注释的边界界定
  vlmApiKey: Schema.string().default('').description('GLM vision-model API key; empty = fall back to env (GLM_API_KEY/ZHIPUAI_API_KEY/ZAI_API_KEY). Takes priority over env when set'),
  vlmBaseUrl: Schema.string().default('https://open.bigmodel.cn/api/paas/v4').description('GLM OpenAI-compatible base URL'),
  vlmModel: Schema.string().default('glm-5.3-flash').description('GLM vision model name'),
  vlmAssistOcr: Schema.boolean().default(false).description('Allow the VLM cloud cortex to read the screen as a third path when BOTH local OCR paths (server L2 + legacy tesseract) fail (semanticConfirm fallback)'),
  // ─── 纪元 Ψ（万脑归一：多协议统一层） ───
  vlmProvider: Schema.string().default('').description('Vision-model platform id (deepseek/openai/anthropic/gemini/qwen/moonshot/doubao/xai/siliconflow/openrouter/ollama/lmstudio/vllm/custom; unknown ids are treated as OpenAI-compatible custom endpoints); empty = auto-detect from env (GLM envs first, then DeepSeek, then each platform envKeys)'),
  vlmCoordDomain: Schema.string().default('auto').description('Psi-10: explicit override of the reply bbox coordinate domain for models the capability table has no evidence for (future company models, unregistered local fine-tunes): "thousand" = 0-1000 normalized (rescaled to request-image pixels), "pixel" = already pixels (zero touch, no annotation); "auto" (default) = trust model-family evidence only, otherwise annotate coord-domain-ambiguous without guessing. Unknown/dirty values fall back to auto'),
  vlmFallbackProviders: Schema.string().default('').description('R3-2: CSV fallback platform chain (e.g. "anthropic,gemini") minted into a failover pool behind the primary; each segment may carry a per-brain model override as "id=model" (e.g. "glm=glm-4v-flash" - explicit model beats the registry preset default; keys still resolve via each platform env); empty = no pool'),
  // ─── 纪元 Λ（开箱即亮） ───
  vlmAutoAdoptLocal: Schema.boolean().default(true).description('When NO vision brain is configured at all (no config, no env), auto-adopt a local zero-key vision service (Ollama/LM Studio/vLLM loopback probe, 1.5s budget each); off = skip straight to the wizard'),
  vlmOnboardingEnabled: Schema.boolean().default(true).description('When NO vision model is resolvable at all (no archive, no local service, no env), pop up the local connection wizard page (loopback HTTP server + default browser); off = stay dark until manual configuration'),
  vlmOnboardingPort: bNum(1, 65_535).default(18432).description('Default port for the connection wizard server (falls back +1 up to +8 when occupied)'),
  // ─── 纪元 Φ（自主智能环） ───
  autonomyEnabled: Schema.boolean().default(false).description('Enable the autonomous loop meta-tool (autonomous_run): goal -> perceive -> judge -> constitution -> execute -> verify -> evolve. Off = tool not mounted'),
  autonomyUiaPerception: Schema.boolean().default(false).description('Opt-in autonomy UIA perception: only when the host supplies targetWindowId, read the exact Windows window tree and merge interactive controls with OCR. Default off preserves the legacy perception path'),
  autonomyNativeControl: Schema.boolean().default(false).description('Enable CLICK CONTROL for exact quoted UIA button, tab or checkbox names in a bound window. Requires UIA perception and execution probes. No visual-model fallback.'),
  autonomyIconFocusCheck: Schema.boolean().default(false).description('On spatial disagreement for an exact, unique UIA button or tab, recheck the full window with the candidate area magnified. When context check is also enabled, both extra views must agree. May accept false matches. Default off.'),
  autonomyIconRegionCheck: Schema.boolean().default(false).description('Bind exact quoted button icon requests to a free native interior before two visual observations. Requires native controls, W1 execution, UIA identity and a pinned window. An overlapping vote needs strict point agreement and a positive marked review. Default off.'),
  autonomyIconContextCheck: Schema.boolean().default(false).description('On spatial disagreement, allow one offset full-window cross-check for an exact, unique quoted UIA button or tab. May recover false matches. Default off. Requires UIA and local point grounding.'),
  autonomyIconActionabilityCheck: Schema.boolean().default(false).description('Require local pixel checks and a marked-image YES for CLICK ICON targets. May reject valid controls. Existing window, UIA and execution guards still apply.'),
  autonomyBrowserEndpoint: Schema.string().default('').description('Explicit local CDP debugger origin for browser_goal. Leave blank to disable. Never starts a browser.'),
  autonomyBrowserTargetId: Schema.string().default('').description('Exact host-selected Chromium page target ID for browser_goal. No automatic tab selection.'),
  autonomyBrowserStatePath: Schema.string().default('').description('Optional absolute path to a trusted browser_goal JSON transition plan. Bind an exact goal, page URL, separate state file and allowed field changes. Version 1 preserves the baseline until the final click. Version 2 binds each button or requested text field and the final button to independently verified steps. Version 3 checks each transfer against a host source before input and verifies either autosaves or submission. Version 4 verifies every literal field, including unordered multi-select sets, against a pinned record and revision. An optional reservation binds the final commit to one host operation. Empty disables this file requirement.'),
  autonomyBrowserChoices: Schema.boolean().default(false).description('Allow explicit browser_goal checkbox and radio changes followed by a named button on a pinned page. Each click requires host policy approval. Earlier changes may remain after failure.'),
  autonomyBrowserFocus: Schema.boolean().default(false).description('Allow focus only on a uniquely named plain textbox or one identified in a single ordered row or column. Can trigger page events. No click or text.'),
  autonomyBrowserMultiSelect: Schema.boolean().default(false).description('With autonomyBrowserFields and autonomyBrowserText, allow explicit exact sets in native multiple lists on a pinned page. Only empty or matching selections are accepted. One edit per list may trigger scripts.'),
  autonomyBrowserFields: Schema.boolean().default(false).description('With autonomyBrowserText, permit explicitly typed date, time, month, datetime-local, number and single select fields on one trusted page. An explicit standalone list command can change an implicit first option. Refuse ambiguous choices or conflicting presets.'),
  autonomyBrowserDateOrder: Schema.string().default('').description('Host interpretation of slash dates in browser field instructions. Empty rejects slash dates. Use mdy or dmy only with a known source convention. ISO dates need no setting.'),
  autonomyBrowserForms: Schema.boolean().default(false).description('With autonomyBrowserText, enable reviewed drafts, partial JSON record drafts and ordered mixed forms on a pinned trusted page. Record keys can explicitly request word wildcards. Choice edits also require autonomyBrowserChoices. Inputs and option events may autosave.'),
  autonomyBrowserSearchTemplate: Schema.string().default('').description('With autonomyBrowserForms, optional trusted JSON search template containing pattern, title and button. By default bind one titled table. An optional rows object grants exact aliases, button alternatives and untitled row access on the pinned page. Empty disables this mapping.'),
  autonomyBrowserVisualCount: Schema.boolean().default(false).description('With autonomyBrowserTransfer and autonomyBrowserText, count uniform visible squares or circles on a trusted page. Requires explicit entry and submit instructions. Verify the local screenshot against the bound shapes before acting.'),
  autonomyBrowserTransfer: Schema.boolean().default(false).description('With autonomyBrowserText, allow explicit same-page transfer and computation from a table, expression, paragraph or textarea to plain text inputs on one trusted pinned document. Use only with non-sensitive data. Recheck sources through submission. No clipboard.'),
  autonomyBrowserText: Schema.boolean().default(false).description('Allow explicit non-secret browser text edits on one trusted, pinned page. Fill empty fields only, verify the entire text form and activate a named final button. Script events may have effects before submission.'),
  autonomyBrowserPointSearch: Schema.boolean().default(false).description('With point refinement on a trusted replacement-only board, compare integer corrections within three CSS pixels. May trade marker angle for lower worst marker and segment error, even after historical calibration. Allows no additional clicks beyond the refinement budget.'),
  autonomyBrowserPointRefinement: Schema.boolean().default(false).description('Allow at most one separately authorized corrective point placement on a trusted SVG board where the next click replaces the last marker. Requires spatial and sequence, three steps and no external state contract. Never use on additive or consequential surfaces.'),
  autonomyBrowserPointCalibration: Schema.boolean().default(false).description('Learn a bounded marker offset from two verified point placements on the same trusted drawing surface. Keeps process-local observations for up to ten minutes. Requires autonomyBrowserSpatial and autonomyBrowserSequence.'),
  autonomyBrowserHighlight: Schema.boolean().default(false).description('Enable trusted mouse text selection on a trusted isolated web page. Requires autonomyBrowserSequence. A separate button click must be explicitly requested.'),
  autonomyBrowserPlacement: Schema.boolean().default(false).description('Enable bounded object placement on a trusted isolated board. Requires spatial and sequence permissions. Each drop can persist.'),
  autonomyBrowserPlacementSubmit: Schema.boolean().default(false).description('Allow a bare placement instruction to include the sole Submit button on an isolated exercise page. Requires placement permission. Leave disabled for drag-only instructions.'),
  autonomyBrowserReorder: Schema.boolean().default(false).description('Enable trusted pointer reordering on a single jQuery UI Sortable list or grid. Requires autonomyBrowserSequence. An earlier drop can persist even if verification fails.'),
  autonomyBrowserReorderSubmit: Schema.boolean().default(false).description('Treat a bare numeric sorting request as including a click on the sole Submit button. Enable only on an isolated exercise page with that convention. Requires autonomyBrowserReorder.'),
  autonomyBrowserCalendar: Schema.boolean().default(false).description('Allow trusted Chromium clicks on a readonly date picker, single-month navigation and a separate submit button. Requires autonomyBrowserSequence and autonomyBrowserExplore. Set autonomyBrowserDateOrder for slash dates. Changes may persist.'),
  autonomyBrowserRanges: Schema.boolean().default(false).description('Adjust integer sliders and spinners using focused Chromium arrow keys on a trusted isolated page. Requires autonomyBrowserSequence. Each changed control is one step with up to 100 verified presses, 128 in total. A checkbox requires autonomyBrowserChoices. Earlier changes can persist.'),
  autonomyBrowserFigures: Schema.boolean().default(false).description('Allow single native clicks from explicit visual selection and classification instructions on a trusted isolated page. Requires local image checks. Bare count questions are preview-only by default.'),
  autonomyBrowserGestureSubmitTouch: Schema.boolean().default(false).description('Use one cancellable touch for the final button after placement, text selection, list sorting or drawing on an exclusive trusted Chromium page. Keeps the gesture on the mouse. No input fallback or automatic retry.'),
  autonomyBrowserChoiceTouch: Schema.boolean().default(false).description('Use cancellable single-touch input for visual choices only. Requires VisualChoices and exclusive control of a trusted isolated Chromium page. No mouse fallback. A press, cancel or unacknowledged tap may have effects.'),
  autonomyBrowserVisualChoices: Schema.boolean().default(false).description('Select by parity or primary hue on an isolated trusted board. Requires figures, choices and sequence. Recheck the complete visible selection before an explicit Submit or Check click. Earlier clicks may persist.'),
  autonomyBrowserCardChoice: Schema.boolean().default(false).description('Allow sequential reveals and the explicitly named Submit or Check button on a trusted isolated numeric card board. Requires figures, exploration and sequence. Earlier clicks can persist.'),
  autonomyBrowserNumberOrder: Schema.boolean().default(false).description('Allow explicitly ordered clicks on visible SVG digits. Later steps may use verified positions after uniform masking. Requires figures and sequence permissions. Earlier clicks can persist.'),
  autonomyBrowserFigureAnswers: Schema.boolean().default(false).description('Also allow a bare visual count question to request one matching numeric button click. Requires autonomyBrowserFigures. Only enable on dedicated answer panels.'),
  autonomyBrowserSpatial: Schema.boolean().default(false).description('Enable geometric pointing, drawing and bounded drags on a trusted SVG board followed by a separate named button. Requires autonomyBrowserSequence. Uses native Chromium input and local image checks only on these goals. Earlier changes can persist even when submission stops.'),
  autonomyBrowserNativeInput: Schema.boolean().default(false).description('Use Chromium mouse input on a trusted, isolated host-pinned page for direct buttons and sequences. Automatically includes reachability checks. A press can cause changes even if the click is unconfirmed.'),
  autonomyBrowserSuggestions: Schema.boolean().default(false).description('Select a visible autocomplete item by literal prefix and optional suffix on a trusted isolated page. Requires exploration, sequences, forms, choices, text and typed fields. Typing may send data to the provider.'),
  autonomyBrowserSuggestionSubmit: Schema.boolean().default(false).description('Treat bare suggestion instructions as including the sole Submit button on a dedicated exercise. Requires autonomyBrowserSuggestions. Explicit requests to skip submission take precedence.'),
  autonomyBrowserSuggestionTouch: Schema.boolean().default(false).description('Use a single touch for autocomplete options and Submit on a trusted exclusive page. Requires Suggestions. Do not share the touch device. Never switches to mouse on failure.'),
  autonomyBrowserNumericTouch: Schema.boolean().default(false).description('Use single touch for all numeric feedback exercise buttons on an exclusive trusted page. Requires NumericFeedback. No mouse fallback. A press or unacknowledged release may have effects.'),
  autonomyBrowserNumericFeedback: Schema.boolean().default(false).description('On a trusted isolated numeric exercise, allow bounded sampling or higher/lower feedback. Requires exploration, sequences and forms. Numeric edits also require text and typed fields. Never use for credentials or consequential actions.'),
  autonomyBrowserTrees: Schema.boolean().default(false).description('Allow exact visible tree items and bounded branch exploration on a trusted pinned page. Requires exploration and sequences.'),
  autonomyBrowserMenus: Schema.boolean().default(false).description('Allow exact menu paths on a pinned trusted browser page. Requires exploration and sequence permissions. Opens named triggers, hovers over explicit parents and clicks the final visible item.'),
  autonomyBrowserPanelActions: Schema.boolean().default(false).description('Allow explicit panel switches and expansions with trusted Chromium clicks on an isolated pinned page. Requires autonomyBrowserExplore. An additional button inside the opened panel also requires autonomyBrowserSequence.'),
  autonomyBrowserDialogs: Schema.boolean().default(false).description('Enable explicitly requested dialog button clicks with trusted Chromium input on a host-pinned page. Close requests require stable dismissal. A press may have effects.'),
  autonomyBrowserLayeredButtons: Schema.boolean().default(false).description('Allow overlapping sibling buttons in explicit native browser sequences only when all blocking buttons are also bound steps. Requires autonomyBrowserSequence and autonomyBrowserNativeInput.'),
  autonomyBrowserSequenceReflow: Schema.boolean().default(false).description('Allow the same bound buttons to settle at new positions between verified native clicks. Requires autonomyBrowserSequence and autonomyBrowserNativeInput. Each next action still needs a fresh decision.'),
  autonomyBrowserReachCheck: Schema.boolean().default(false).description('Require native buttons, accessible names and browser hit tests for direct button goals and sequences. Allow an exposed point only behind a co-bound sibling button.'),
  autonomyBrowserSequence: Schema.boolean().default(false).description('Allow 2 to 8 distinct named buttons in explicit order or bounded directory, table and search sequences on one host-pinned page. Recheck each step, including requested delays and newly revealed buttons. Earlier clicks may persist after failure.'),
  autonomyBrowserExplore: Schema.boolean().default(false).description('Allow explicit browser_goal searches within up to eight tabs, accordion sections or result pages, a sole native button and explicit scrolling drafts on a pinned page. Each step follows host approval policy.'),
  autonomyBrowserPageUrl: Schema.string().default('').description('Exact top-level page URL for browser_goal, including query and fragment. Use only trusted pages without URL secrets.'),
  autonomyRequireControlIdentity: Schema.boolean().default(false).description('Require live Windows UIA identity for native and icon clicks. When absent, refuse before dispatch. Available identities are always checked.'),
  autonomyIconPixelCheck: Schema.boolean().default(false).description('Check contrast and dimmed regions before a CLICK ICON proposal. No extra model call. Also included in autonomyIconActionabilityCheck.'),
  autonomyNativeWordChoices: Schema.boolean().default(false).description('Allow explicit English synonym or similar-word checkbox exercises in native_goal. Requires native controls. Uses a bundled offline lexical graph. Button labels remain literal.'),
  autonomyNativeText: Schema.boolean().default(false).description('Fill up to eight visible Windows Edit fields with literal text. Requires guarded_edit, explicit native_goal and foreground windowId. Never clears fields. An explicit final button requires sensitive approval.'),
  autonomyNativeBatchReadback: Schema.boolean().default(false).description('Share two fresh reads across adjacent benign native_goal checkbox states. Probes every target separately. Each required click still needs its own decision.'),
  autonomyNativeTransfer: Schema.boolean().default(false).description('Allow native_goal to mirror explicitly named checkbox, radio or tab states from another Windows window into foreground checkboxes. Rechecks both windows. May leave partial edits.'),
  autonomyNativeTransitions: Schema.boolean().default(false).description('Allow explicit low-risk native_goal sequences that wait for a button to appear, become enabled, or a delay after a click. Keeps the same foreground window and rechecks each target. May leave a partial sequence.'),
  autonomyNativeReobserve: Schema.boolean().default(false).description('For preflighted native_goal checkboxes and radio choices only, allow one read-only observation window after peripheral drift. Requires unchanged control centers, exact tree and hit checks and two byte-identical returns of the original frame. Never retries input.'),
  autonomyEvidenceGraph: Schema.boolean().default(false).description('Frontier Evidence Graph: opt-in bounded cross-frame evidence memory for perception, actions, and final-state observations. Default off preserves the historical autonomy path; enabling it never changes tool results or completion verdicts'),
  autonomyEvidenceGraphAudit: Schema.boolean().default(false).description('Frontier Evidence Graph Audit: opt-in read-only as-of timeline and causal audit summary at autonomous_run end. Default off preserves historical output; it requires autonomyEvidenceGraph, exposes digests/lengths rather than raw evidence text, reports snapshot status as non-historical, and never changes completion verdicts'),
  autonomyTrajectoryTrustGate: Schema.boolean().default(false).description('Frontier Trajectory Trust Gate: opt-in cross-source consistency check before publishing achieved. Default off preserves historical behavior; enabling it requires autonomyTaskStateLedger, autonomyEvidenceGraph, autonomyEvidenceGraphAudit, and an independent finalStateObserver. Critical contradictions veto achieved to failed; it never replaces constitution, approval, freshness, surface, lifecycle, verifier, or final-state authority'),
  autonomyEvidenceGraphPersistence: Schema.boolean().default(false).description('Frontier Evidence Graph Persistence: opt-in versioned, digest-checked, atomic snapshot save/load. Default off preserves historical behavior; it requires autonomyEvidenceGraph and a non-empty autonomyEvidenceGraphPath, never restores authority or approval, and never changes completion verdicts'),
  autonomyEvidenceGraphPath: Schema.string().default('').description('Host-controlled Evidence Graph snapshot path. Empty disables persistence; used only when autonomyEvidenceGraphPersistence is enabled'),
  autonomyPredictivePlanner: Schema.boolean().default(false).description('Frontier Predictive Planner: opt-in bounded beam search over policy-produced candidates using world-model priors, counterfactual utility, evidence conflicts, and information gain. Default off preserves historical behavior; the planner never invents actions or bypasses constitution, approval, freshness, or final-state gates'),
  autonomyPredictiveMaxDepth: bNum(1, 5).default(3).description('Predictive Planner maximum search depth (1..5), default 3; each real action is followed by fresh perception and replanning'),
  autonomyPredictiveBeamWidth: bNum(1, 8).default(4).description('Predictive Planner beam width (1..8), default 4; node/model-read/duration caps remain enforced inside the planner'),
  autonomyPredictiveResidualRoi: Schema.boolean().default(false).description('Frontier Predictive Residual ROI: opt-in one-shot handoff from a model-backed Predictive Planner transition to the next Active ROI Planner pass. Default off preserves historical perception; it requires autonomyPredictivePlanner, vlmActivePerception, and vlmActiveRoiPlanner to have effect, never treats predictions as element facts or completion evidence, and never bypasses safety gates'),
  autonomyPredictiveOutcome: Schema.boolean().default(false).description('Frontier Predictive Outcome: opt-in bounded reconciliation of model-backed planner transitions with real dispatch receipts and the next fresh perception. Default off preserves historical output; it requires autonomyPredictivePlanner, exposes only secret-safe calibration summaries and digests, never turns predictions into facts or completion evidence, and never changes action or safety-gate decisions'),
  autonomyPredictiveCalibrationFeedback: Schema.boolean().default(false).description('Frontier Predictive Calibration Feedback: opt-in conservative damping of the Predictive Planner world-model weight from observed match rate and Brier score. Default off preserves historical planning; it requires autonomyPredictivePlanner and autonomyPredictiveOutcome, never changes the candidate set, and never bypasses safety or final-state gates'),
  autonomyAnticipatoryPolicyTree: Schema.boolean().default(false).description('Frontier Anticipatory Policy Tree: opt-in one-shot continuation compiled from a model-backed predictive plan. It requires autonomyPredictivePlanner, binds the next action to screen type, goal/spec digests, predecessor outcome, and live target identity, consumes on mismatch, and never bypasses constitution, approval, freshness, lifecycle, or final-state gates'),
  autonomySpeculativeExecution: Schema.boolean().default(false).description('Frontier Speculative Execution: opt-in host-owned copy-on-write shadow execution with digest-bound validated replay for a bound continuation. It requires an explicitly injected isolated branch runner and an atomic commit port, rejects stale reads and external-effect writes during replay, never treats shadow results as live facts, and never bypasses constitution, approval, freshness, lifecycle, or independent final-state gates'),
  autonomyNativeLoop: Schema.boolean().default(false).description('Frontier Native Typed Loop: opt-in explicit phase/state/budget/invariant sidecar for the autonomous loop. Default off preserves historical behavior; it never replaces constitution, approval, freshness, execution, or final-state gates'),
  autonomyVerifierEnsemble: Schema.boolean().default(false).description('Frontier Verifier Ensemble: opt-in process quorum/conflict arbitration plus mandatory independent final-state observation. Default off preserves historical behavior; when enabled, missing final-state observer fails closed and trusted process failures veto completion'),
  autonomyTaskStateLedger: Schema.boolean().default(false).description('Frontier Task State Ledger: opt-in bounded long-horizon constraints, criteria, action and final-state memory. Default off preserves historical behavior and result shape; it never replaces GoalStateMachine or the independent final-state observer'),
  autonomyTaskStatePersistence: Schema.boolean().default(false).description('Frontier Task State Persistence: opt-in versioned, digest-checked, atomic snapshot save/load. Default off preserves historical behavior; it requires autonomyTaskStateLedger and a non-empty autonomyTaskStatePath, restores observation history only on explicit autonomy_resume, never restores authority/approval/leases/completion, and never changes completion verdicts'),
  autonomyTaskStatePath: Schema.string().default('').description('Host-controlled Task State snapshot path. Empty disables persistence; used only when autonomyTaskStatePersistence is enabled'),
  autonomyTaskStateEvidence: Schema.boolean().default(false).description('Frontier Task State Evidence: opt-in causal projection of Task State Ledger revisions, criteria, constraints, actions, checkpoints, and events into Evidence Graph. Default off preserves historical behavior; it requires autonomyTaskStateLedger and autonomyEvidenceGraph, never changes completion verdicts, and never retains payloads, typed text, paths, or approval tokens'),
  autonomyBehaviorNarrative: Schema.boolean().default(false).description('Frontier Behavior Narrative: opt-in compact, deterministic, secret-safe action/outcome/frame-change narrative in the autonomous_run anchor. Default off adds no output; it does not judge success or retain typed text, payloads, screenshots, or approval tokens'),
  autonomyContinuationCarriers: Schema.boolean().default(false).description('Frontier Continuation Carriers: opt-in evidence-bound reusable progress context folded from Task State and Evidence Graph. Default off preserves historical behavior and output; it requires autonomyTaskStateLedger and autonomyEvidenceGraph, never executes actions or models, and never replaces safety gates, verifier quorum, or independent final-state authority'),
  autonomyContinuationCompaction: Schema.boolean().default(false).description('Frontier Continuation Compaction Integrity Gate: opt-in deterministic audit of carrier folds for lost obligations/results/constraints/evidence, unsupported status upgrades, duplicate actions, and capacity omissions. Default off preserves historical behavior and output; it requires autonomyContinuationCarriers, autonomyTaskStateLedger, and autonomyEvidenceGraph, fails closed before policy/physical dispatch on critical audit failure, and never replaces safety gates or independent final-state authority'),
  autonomyClaimSupportGate: Schema.boolean().default(false).description('Frontier Claim Support Gate: opt-in deterministic claim-level evidence audit before publishing achieved. Default off preserves historical behavior and output; it requires autonomyTaskStateLedger, autonomyEvidenceGraph, and autonomyTaskStateEvidence, vetoes achieved on missing, stale, cross-scope, non-observable, or contradicted support, and never replaces safety gates or independent final-state authority'),
  autonomyWorkflowStages: Schema.boolean().default(false).description('Frontier Workflow Stage Graph: opt-in explicit stage dependencies and evidence-bound progress folded from a host-provided plan, Task State, and Evidence Graph. Default off preserves historical behavior and output; it requires autonomyTaskStateLedger, autonomyEvidenceGraph, and a valid injected workflowStagePlan, never executes actions or models, and never replaces safety gates, verifier quorum, or independent final-state authority'),
  autonomyWorkflowStageRecovery: Schema.boolean().default(false).description('Frontier Workflow Stage Recovery: opt-in policy decorator that executes only host-declared recoveryActions for stale workflow stages. Default off preserves the built-in policy; it requires autonomyWorkflowStages, a valid workflowStagePlan with recoveryActions, Task State, and Evidence Graph, never invents actions, and never bypasses constitution, approval, freshness, surface, Action Spine, compensation, or independent final-state gates'),
  autonomyCommitContracts: Schema.boolean().default(false).description('Frontier Transactional Commit Contracts: opt-in version-bound precondition/postcondition/read-back enforcement for autonomy physical dispatch. Default off preserves historical behavior and output; enabling it requires host-injected commitContractRegistry and commitStateObserver ports, fails closed on missing or contradictory evidence, and never bypasses constitution, approval, freshness, surface, Action Spine, compensation, or independent final-state gates'),
  autonomyCommitContractEvidence: Schema.boolean().default(false).description('Frontier Commit Contract Evidence: opt-in idempotent projection of transactional commit intent, boundary, and read-back receipts into Evidence Graph action/outcome nodes. Default off adds no graph writes; it requires autonomyCommitContracts and autonomyEvidenceGraph, exposes only secret-safe counts/digest, and never changes execution or completion verdicts'),
  autonomyDecisionState: Schema.boolean().default(false).description('Frontier Decision-Sufficient State Ledger: opt-in deterministic pre-dispatch evaluation of host-declared task intent, resource scope, provenance, evidence freshness, cross-screen composition, and cumulative reservations. Default off preserves historical behavior and output; enabling it requires host-injected decisionStateSource, decisionActionRegistry, and Evidence Graph, fails closed on missing or contradictory state, and never bypasses constitution, approval, freshness, surface, Commit Contracts, Action Spine, compensation, or independent final-state gates'),
  autonomyEodaLedger: Schema.boolean().default(false).description('Frontier EODA Pending-Action Temporal Ledger: opt-in evidence-bound O/proposal/D/A recording and host-trusted keep/update/redecide/abort reconciliation before physical dispatch. Default off preserves historical behavior and output; enabling it requires a host-injected eodaAssessor and Evidence Graph, fails closed on missing or contradictory temporal evidence, and never bypasses constitution, approval, freshness, DSS, Commit Contracts, Action Spine, compensation, or independent final-state gates'),
  autonomyVepGate: Schema.boolean().default(false).description('Frontier Afterglow/VEP Gate: opt-in pre-dispatch detection of abnormally persistent visual evidence for destructive autonomy actions. Default off preserves historical behavior and output; enabling it requires host-injected vepProbe and vepCalibration ports, fails closed on missing, malformed, stale, or mismatched evidence, never calls a model automatically, and never bypasses constitution, approval, freshness, surface, Commit Contracts, Action Spine, compensation, or independent final-state gates'),
  autonomySemanticUpdateArbitration: Schema.boolean().default(false).description('Frontier Semantic Update Arbitration: opt-in deterministic preflight of each drained semantic-update batch before any goal, task-state, persistence, acknowledgement, or dispatch mutation. Default off preserves legacy sequential behavior; enabling it requires a semantic update port, blocks the whole batch on malformed updates, duplicate-id changes, same-base conflicts, stale bases, dependency-order violations, or invalid indexes, and exposes only secret-safe counts, reason codes, and digests'),
  autonomyMemoryProvenance: Schema.boolean().default(false).description('Frontier Memory Provenance Gate: opt-in deterministic origin/derivation authority for remembered UI landmarks. Default off preserves historical clicks; when enabled, benign recall remains usable while sensitive or destructive clicks using missing, unknown, external-ancestry, or digest-mismatched memory fail closed before physical dispatch. It never replaces approval, notarization, freshness, surface, Action Spine, compensation, or final-state gates'),
  autonomySkillProvenance: Schema.boolean().default(false).description('Frontier Skill Memory Provenance Gate: opt-in deterministic origin/derivation authority for executable skills and templates. Default off preserves historical run_skill/macro behavior; when enabled, benign skills remain usable while sensitive or destructive macros using missing, unknown, external-ancestry, or digest-mismatched provenance fail closed before rehearsal or physical dispatch. It never replaces skill signatures, rehearsal, replay gates, approval, Action Spine, compensation, or final-state authority'),
  autonomyReplayProvenance: Schema.boolean().default(false).description('Frontier Journal Replay Provenance Gate: opt-in deterministic origin/derivation authority for exact journal action ranges. Default off preserves historical replay_actions behavior; when enabled, benign ranges remain usable while sensitive or destructive replays using missing, unknown, external-ancestry, or range-digest-mismatched provenance fail closed before prescan or physical dispatch. It never replaces journal integrity, replay gates, approval, Action Spine, compensation, input leases, or final-state authority'),
  autonomyObservationActionLedger: Schema.boolean().default(false).description('Frontier Observation Action Ledger: opt-in bounded, secret-safe causality and cost records for scroll/inspect/ask_vlm/zoom_inspect/switch_window. Default off adds no output; it never executes actions, judges success, or replaces safety gates and the final-state oracle'),
  autonomyObservationActionEvidence: Schema.boolean().default(false).description('Frontier Observation Action Evidence: opt-in idempotent projection of observation-action ledger records into Evidence Graph action/outcome nodes and causal edges. Default off adds no graph writes; it requires autonomyObservationActionLedger and autonomyEvidenceGraph, exposes only secret-safe counts/digest, and never changes completion verdicts'),
  autonomyObservationActionPersistence: Schema.boolean().default(false).description('Frontier Observation Action Persistence: opt-in versioned, digest-checked, atomic snapshot save and explicit autonomy_resume restore. Default off preserves historical behavior; it requires autonomyObservationActionLedger and a non-empty autonomyObservationActionPath, restores observation history only, and never restores authority, approval, budget, leases, or completion'),
  autonomyObservationActionPath: Schema.string().default('').description('Host-controlled Observation Action Ledger snapshot path. Empty disables persistence; used only when autonomyObservationActionPersistence is enabled'),
  autonomyObservationActionBudget: Schema.boolean().default(false).description('Frontier Observation Action Budget: opt-in resource gate for scroll/inspect/ask_vlm/zoom_inspect/switch_window. Default off preserves historical actions; when enabled, exhausted action/time/no-gain limits escalate before execution and never bypass safety gates or the final-state oracle'),
  autonomyObservationActionMaxActions: bNum(1, 64).default(6).description('Observation-action budget maximum actions per run (1..64, default 6). Consumed only when autonomyObservationActionBudget is enabled'),
  autonomyObservationActionMaxMs: bNum(1, 600_000).default(12_000).description('Observation-action budget window in milliseconds from the first allowed observation action (1..600000, default 12000). Consumed only when autonomyObservationActionBudget is enabled'),
  autonomyObservationActionMaxNoGain: bNum(1, 16).default(3).description('Observation-action budget maximum consecutive no-gain observations (1..16, default 3). Unknown frames count conservatively as no gain; consumed only when autonomyObservationActionBudget is enabled'),
  autonomyObservationZoomInspect: Schema.boolean().default(false).description('Frontier Observation Zoom: opt-in zero-physical-dispatch ROI inspection port for autonomy. Default off preserves historical runtime behavior; when enabled it still respects surface, constitution, approval, freshness, lifecycle, verification, and final-state gates'),
  autonomyObservationWindowSwitch: Schema.boolean().default(false).description('Frontier Observation Window Switch: opt-in exact-window-id foreground switch port for autonomy on the current surface. Default off preserves historical runtime behavior; title matching, cross-surface switching, unverified handoff, and unauthorized targets fail closed'),
  autonomyCapabilityRouter: Schema.boolean().default(false).description('Frontier Hybrid Capability Router: opt-in deterministic routing across existing GUI, browser DOM, file/tutorial and other capabilities. Default off preserves historical actions; it never bypasses constitution, approval, freshness, surface, lifecycle, or final-state gates'),
  autonomyInterfaceRepository: Schema.boolean().default(false).description('Frontier Interface Repository: opt-in versioned, immutable, rollback-capable interface metadata for capability routing. Default off preserves historical descriptors; the repository cannot make an unavailable runtime port available or bypass any safety gate'),
  autonomyMcpExecution: Schema.boolean().default(false).description('Frontier MCP Autonomy Execution: opt-in hosted MCP invocation through an explicitly injected trusted execution port. Default off ignores injected MCP ports and preserves historical behavior; enabling it never constructs transports, observers, credentials, or servers, never retries unknown dispatch, and never declares task success'),
  autonomyCliExecution: Schema.boolean().default(false).description('Frontier CLI Autonomy Execution: opt-in hosted CLI invocation through an explicitly injected trusted execution port. Default off ignores injected CLI ports and preserves historical behavior; enabling it never constructs processes, observers, credentials, shells, or commands, never retries unknown dispatch, and never declares task success'),
  autonomyRecoveryGate: Schema.boolean().default(false).description('Frontier Recovery Gate: opt-in pre-dispatch durable recovery check for autonomous runs and resumes. Default off preserves historical behavior; enabling it requires actionSpineLifecycleDurable and fails closed for dangerous interruptions, integrity unknowns, or legacy unbound recovery'),
  physicalRuntimeProfile: Schema.boolean().default(false).description('Frontier Cross-Platform Runtime: opt-in health-derived runtime profile and pre-dispatch validation for surface/window identity and platform semantics. Default off preserves historical requests and adds no health probes; malformed or unsupported targets fail closed when enabled'),
  autonomySurfaceDirector: Schema.boolean().default(false).description('Frontier Runtime Surface Director: opt-in deterministic pinning of one health-declared host/android surface across autonomy capture, geometry, dispatch, freshness, probes, evidence, and final-state requests. Default off preserves historical behavior and adds no health probes; Android must be explicitly configured'),
  autonomySurface: Schema.string().default('').description('Explicit Runtime Surface Director target (host:<index> or android:<serial>). Empty selects host:0 or the sole declared host; Android is never auto-selected. Consumed only when autonomySurfaceDirector is enabled'),
  actionSpineLifecycle: Schema.boolean().default(false).description('Frontier Full Action Spine Lifecycle: opt-in explicit phase/dispatch-boundary/exactly-once settlement runner for physical tools and autonomy dispatch. Default off preserves historical paths; enabling it never bypasses approval, notarization, freshness, focus/surface, verification, or compensation gates'),
  actionSpineLifecycleAudit: Schema.boolean().default(false).description('Frontier Action Lifecycle Audit: opt-in bounded, secret-safe ACTION_LIFECYCLE journal marker for each lifecycle. Default off adds no journal rows or disk I/O; enabling it never changes dispatch, verification, settlement, or tool output'),
  actionSpineLifecycleDurable: Schema.boolean().default(false).description('Frontier Durable Action Lifecycle: opt-in synchronous WAL intent/boundary/settlement journal with crash recovery. Default off preserves historical paths; enabling it requires a configured journal disk path and fails closed before dispatch when durable intent cannot be written'),
  actionSpineInputHoldLifecycle: Schema.boolean().default(false).description('Frontier Durable Input Hold: opt-in synchronous WAL lease lifecycle for hold_key/hold_mouse/release_hold/release_all_holds. Default off adds no WAL rows or output; enabling it requires actionSpineLifecycle and actionSpineLifecycleDurable and fails closed before physical down/up when intent cannot be written'),
  actionSpineLifecycleDurableFsync: Schema.boolean().default(false).description('Opt-in file-level fsync for durable Action Lifecycle WAL appends, genesis and key creation. Default off preserves appendFileSync OS-delivery semantics; POSIX directory fsync is reported separately and Windows directory fsync may be unsupported'),
  actionSpineLifecycleDurableSingleWriter: Schema.boolean().default(false).description('Opt-in same-machine single-writer WAL lease plus startup tip/seq/boot adoption and tail salvage. Default off adds no lock; when enabled, a live or ambiguous lock fails closed'),
  actionSpineLifecycleDurableStaleRecovery: Schema.boolean().default(false).description('Opt-in stale WAL lock recovery only when the recorded PID is dead and the lease is older than the safety threshold. Recovery atomically quarantines the old lock by owner token and never unlinks a live replacement lock'),
  actionSpineCompensationLifecycle: Schema.boolean().default(false).description('Frontier Compensation Lifecycle: opt-in observer over existing reversalEscrow compensation with bounded per-plan status and a secret-safe ACTION_COMPENSATION journal marker. Default off adds no observer, marker, waiting, or output changes; it never executes compensation or replaces the escrow ledger'),
  actionSpineCompensationWaitMs: bNum(0, 5_000).default(0).description('Optional bounded wait for compensation terminal status before automatic Action Lifecycle tools return (0..5000ms). Default 0 preserves non-blocking behavior; timeout returns the current snapshot and never changes approval, dispatch, or settlement semantics'),
  autonomyMaxSteps: bNum(1, 1000).default(24).description('Autonomous loop per-run step cap (both the loop fuse and the constitution hard stop), default 24'),
  autonomyTimeBudgetSec: bNum(1, 86_400).default(300).description('Autonomous loop per-run wall-clock budget in seconds, default 300'),
  autonomyAllowTiers: Schema.string().default('benign').description('CSV of risk tiers allowed to run autonomously without approval (values: benign, sensitive; destructive is always constitution-gated), default "benign"'),
  autonomyVlmWhenUncertain: Schema.boolean().default(true).description('Consult the GLM cortex when element matching is low-confidence or tied (PolicyEngine uncertainty arbitration), default true'),
  autonomyForbiddenKeywords: Schema.string().default('').description('CSV of extra danger keywords appended to the autonomy constitution scan list (goal/target/payload text scan), empty = none'),
  autonomyTracePath: Schema.string().default('').description('Append-only JSONL trace path for autonomous runs (begin/step/finish event lines replayed on load) enabling autonomy_resume across processes; empty = in-memory only (resume tokens live and die with the process). Every append first durably writes a `.append-intent`; failed writes roll back to the prior byte boundary, while failed rollback or intent cleanup leaves fail-closed replay/resume evidence that compaction cannot wash away. A `.corruption` sidecar also records rollback failure'),
  finalStateChecksPath: Schema.string().default('').description('Host-controlled JSON path for independent final-state checks bound exactly to goal and ordered successCriteria (1-256 trimmed criteria per task, each at most 200 characters; excess criteria reject the whole configuration without truncation); supports bounded file/directory existence, fileExists with conjunctive minBytes/maxBytes, streaming SHA-256 (64 MiB hash cap with mutation detection), case-insensitive contains/containsRegex and headBytes (1 MiB maximum, default 64 KiB, prefix-only with post-match mutation detection, zero-size pseudo-files read by actual content, terminable 1-second regex worker, POSIX nonblocking open and redacted evidence; JavaScript empty character classes are rejected and ] requires escaping), fileContains, macro-free DOCX/XLSX/PPTX/ODP officeTextContains with optional mutually exclusive entry, sheet, or 1-based slide (slide 1-128 and ODP only), plus Windows-only processRunning/processAbsent (name or names with optional conjunctive pid), windowExists/windowAbsent/windowCount (safe titleRegex with equals/gte/lte), registryKey (optional hive/key/exists) and registryValue (hive/key/value with mutually exclusive equals or contains). Registry absence requires exit code 1 plus explicit not-found; ACL, syntax, malformed output and unknown failures are errors, and registry data never enters evidence. Registry queries accept blank lines and descendant subkey sections without mixing their values into the root, and both stdout and stderr are bounded to 1 MiB. The envVar check reads the current host process environment with a trimmed control-free name of 1-255 characters; exact equals is case-sensitive, contains is case-insensitive, and both selectors conjunctively match when present (equals at most 4096 characters and may be empty; contains 1-4096 characters). Values are strings of at most 32767 characters without NUL. Each final-state request shares one promised snapshot per variable and the next request resamples; undefined fails, while read errors, non-strings, NUL and oversize values are errors. holdMs, exists and file-content/integrity fields are rejected, and evidence never includes the observed value or selector text. Checks may be composed with not, allOf and anyOf; not preserves child errors, allOf returns fail before error when both occur, and anyOf passes on any real pass, errors only when every alternative errors, and otherwise fails. Composition is bounded to 256 total nodes per task and 16 combinator levels. Empty preserves legacy OCR-only behavior; invalid configuration, unbound tasks, malformed packages, unsafe regex, unsupported hosts, and channel errors block achievement'),
  autonomySemanticInboxDir: Schema.string().default('').description('Opt-in directory of authorized external task-semantic update envelopes; only regular .json files with valid HMAC-SHA256 signatures are consumed. Empty = disabled. A persistent criteria ledger must accept the update before an HMAC-authenticated atomic acknowledgement receipt is written in .semantic-inbox-receipts for at-least-once deduplication; unacknowledged messages are redelivered across drains and process restarts, while duplicate IDs within one batch are delivered once. Receipt failure or more than 4096 active receipts for one pilot stops dispatch. After an acknowledgement receipt is durably written, its matching source envelope is removed; drain also removes acknowledged crash leftovers before applying the 256-unacknowledged-file cap, while unacknowledged and other-pilot envelopes remain untouched. Removal failure stops dispatch and leaves acknowledgement retryable'),
  autonomySemanticInboxKeyEnv: Schema.string().default('DSH_SEMANTIC_INBOX_KEY').description('Environment variable holding the semantic-inbox HMAC key as exactly 64 hex characters; the key itself must never be placed in config'),
  autonomySemanticInboxSources: Schema.string().default('').description('CSV allowlist of authorized semantic-inbox sources (case-insensitive, e.g. email,teamchat); empty with an inbox directory = fail-closed'),
  autonomySemanticHttpUrl: Schema.string().default('').description('Opt-in HTTPS endpoint for authorized external task-semantic update envelopes. Empty = disabled. TLS is mandatory, redirects and URL credentials/fragments are rejected, and requests carry a timestamped HMAC with key id and pilot domain'),
  autonomySemanticHttpKeyEnv: Schema.string().default('DSH_SEMANTIC_INBOX_KEY').description('Environment variable holding the HTTPS semantic request/message HMAC key as exactly 64 hex characters; the key itself must never be placed in config'),
  autonomySemanticHttpSources: Schema.string().default('').description('CSV allowlist of authorized HTTPS semantic message sources (case-insensitive, e.g. email,teamchat); empty with an HTTP URL = fail-closed'),
  autonomySemanticHttpReceiptDir: Schema.string().default('').description('Receipt root for HTTPS semantic acknowledgements. A receipt is persisted only after the criteria ledger accepts the update; unacknowledged messages are redelivered across polls and process restarts'),
  autonomySemanticHttpTimeoutMs: bNum(1, 60_000).default(5000).description('Total HTTPS semantic pull timeout in milliseconds, including bounded response-body reading; timeout or any channel error stops autonomous dispatch'),
  autonomySemanticImapHost: Schema.string().default('').description('Opt-in IMAP host for authorized email task-semantic envelopes. Empty = disabled. IMAP always uses implicit TLS with system CA and hostname verification; no plaintext downgrade, STORE, flag mutation, or message deletion'),
  autonomySemanticImapPort: bNum(1, 65_535).default(993).description('IMAP TLS port; default 993. The wire protocol remains implicit TLS on every allowed port'),
  autonomySemanticImapMailbox: Schema.string().default('INBOX').description('IMAP mailbox selected read-only; control characters are rejected'),
  autonomySemanticImapUserEnv: Schema.string().default('DSH_SEMANTIC_IMAP_USER').description('Environment variable holding the IMAP LOGIN username; the username itself must never be placed in config'),
  autonomySemanticImapPassEnv: Schema.string().default('DSH_SEMANTIC_IMAP_PASS').description('Environment variable holding the IMAP LOGIN password; the password itself must never be placed in config'),
  autonomySemanticImapKeyEnv: Schema.string().default('DSH_SEMANTIC_INBOX_KEY').description('Environment variable holding the semantic-envelope HMAC key as exactly 64 hex characters; the key itself must never be placed in config'),
  autonomySemanticImapSources: Schema.string().default('').description('CSV allowlist of authorized IMAP message sources (case-insensitive, e.g. email); empty with an IMAP host = fail-closed'),
  autonomySemanticImapSenders: Schema.string().default('').description('Optional CSV allowlist of exact From addr-spec values; display names are not trusted. Empty = no extra sender filter, while HMAC/source/pilot/time validation remains mandatory'),
  autonomySemanticImapReceiptDir: Schema.string().default('').description('Receipt root for IMAP acknowledgements. Only a single-part text/plain body containing one complete signed JSON envelope is consumed; unacknowledged UNSEEN mail is redelivered across polls and process restarts because BODY.PEEK never marks it seen. A valid zero-length BODY[] literal is an empty message and is skipped without blocking later messages'),
  autonomySemanticImapTimeoutMs: bNum(1, 60_000).default(5000).description('Total IMAP semantic pull timeout in milliseconds, covering TLS connect, LOGIN, SELECT, UID SEARCH UNSEEN, UID FETCH BODY.PEEK[], and bounded body reads'),
  autonomySemanticImapMaxMessages: bNum(1, 256).default(256).description('Maximum UNSEEN UIDs fetched per IMAP poll; exceeding the limit stops dispatch'),
  autonomySemanticImapMaxMessageBytes: bNum(1, 4_194_304).default(65_536).description('Maximum raw RFC822 bytes fetched per IMAP message; literal declarations and returned bodies are both bounded'),
  // ─── 纪元 Ξ（Ξ-A 进化存档与进化编排） ───
  kernelStatePath: Schema.string().default('').description('Kernel evolution-state JSON path (atomic tmp+rename write): params/evidence/generations carried across sessions (restored on load, saved on unload and after evolution ticks); empty = memory only'),
  kernelEvolutionEnabled: Schema.boolean().default(false).description('Master switch for production kernel evolution: throttled calibrator ticks on user-message hooks; false (default) = bookkeeping only, zero behavior change'),
  // ─── 地基速修（P1） ───
  ioTimeoutMs: bNum(0, 3_600_000).default(15000).description('IO timeout in ms. Expired queued inputs are dropped. Active calls keep the lock until settled. Set 0 to disable the IO timer.'),
  // ΤΕΛ-6（真机立法 2026-11-18：kimi org max RPM 3 共享配额 burst 全 429）：
  // 进程级最小步间隔，宿主规划+插件 VLM 合计调用率压在配额下；0 = 关闭零回归
  minStepIntervalMs: bNum(0, 600_000).default(0).description('Provider-RPM-aware pacing: minimum wall-clock interval (ms) between consecutive tool-call starts, process-wide (shared provider quota). 0 = off (default); low-RPM deployments (e.g. org max RPM 3) set ~45000 so host planning + plugin VLM stay under quota'),
  // ΤΕΛ-8c（D-G30 收口）：缺省串补齐 ctrl+shift+esc,alt+space 两键 —— 与
  // system.hotkeyPolicy 的装载期补全 withPan10DefaultAdditions 收敛同一生效缺省
  //（字面与该模块 canonical 完全一致 ⇒ 补全函数自此对缺省路径自动变 no-op，
  // 幂等兜底保留防镜像漂移）；显式配置（含显式空串=明示不设防）逐字节生效不被越权。
  hotkeyBlacklist: Schema.string().default('alt+f4,meta,meta+l,meta+r,meta+d,win,cmd+q,ctrl+alt+delete,ctrl+shift+esc,alt+space').description('Comma-separated system-hotkey blacklist (lowercase key names): press_hotkey matches are rejected outright (window-close / OS-shell escape moves: alt+f4, meta/win, ctrl+alt+delete, ctrl+shift+esc task manager, alt+space window menu)'),
  // ─── 纪元 Ρ（双钥公证锁） ───
  enableNotarizationLock: Schema.boolean().default(true).description('Two-key semantic notarization for irreversible actions: OCR-read label + whitebox control name + model self-description — ANY channel seeing danger blocks (fail-heavy); channels absent degrade honestly to legacy single-channel behavior'),
  notarySemanticHandshake: Schema.boolean().default(true).description('Semantic handshake: the OCR-read label at the click point must agree with the model description, otherwise reject and demand re-description (defeats injection lying about the target)'),
  // ─── 纪元 Γ（注视经济） ───
  foveatedEncoding: Schema.boolean().default(false).description('Foveated encoding: center region at native resolution, periphery downsampled — maximize information gain per VLM token; false (default) = uniform encoding (legacy)'),
  foveaSize: bNum(0.01, 1).default(0.5).description('Fovea window edge as a fraction of the encoded image (square), default 0.5'),
  foveaPeripheryScale: bNum(1, 16).default(2).description('Periphery downsampling factor (>1: periphery shrunk by this factor then scaled back into place), default 2'),
  // ─── 纪元 Υ（认知睡眠周期） ───
  enableSleepCycle: Schema.boolean().default(false).description('Cognitive sleep cycle: on session end run the six-act offline consolidation (replay -> distill -> immune -> calibrate -> audit -> morning report); fully offline, idempotent via watermark'),
  sleepTracePath: Schema.string().default('').description('Sleep watermark + morning-report JSONL path; empty = memory only (cross-process idempotency lost)'),
  // ─── 纪元 Η（认识论闭环） ───
  enableEpistemicGate: Schema.boolean().default(true).description('Epistemic gate in the autonomy loop: calibrated confidence x error-cost adjudicates proceed/ask_human/abort BEFORE the constitution check (the agent asks for help at mathematically justified moments)'),
  // ─── 纪元 Κ（惊异课程） ───
  curriculumEnabled: Schema.boolean().default(false).description('Surprise-driven curriculum: gym world generation samples proportional to the production worldModel surprise spectrum, P(world) ~ exp(beta*surprise); false (default) = uniform (legacy)'),
  curriculumBeta: bNum(0, 10).default(1).description('Surprise-curriculum temperature beta: higher = more concentration on high-surprise scenes, default 1.0'),
  // ─── 纪元 Π（行为公证账本） ───
  notaryEndpoint: Schema.string().default('').description('RFC 3161 timestamp-authority (TSA) endpoint; empty = local-time anchors only (honestly labeled source:local, zero network)'),
  notaryTracePath: Schema.string().default('').description('Append-only JSONL path for anchor records (tolerant of torn last lines); empty = memory only (anchor chain lost across processes)'),
  notaryAutoAnchor: Schema.boolean().default(false).description('Automatically mint one anchor (chain tip + MMR root + timestamp) for the journal on unload; false (default) = notarize only manually via the quality_checkup notarize action'),
  // ─── 纪元 Μ（万脑联邦进化） ───
  federationEndpoint: Schema.string().default('').description('Federation aggregation endpoint; empty = zero network (local mint/merge/apply still fully functional for multi-process and test use)'),
  federationEpsilon: bNum(0.001, PRIVACY_BUDGET_EPSILON_TOTAL).default(1).description('Differential-privacy epsilon for federated evidence digests (Laplace count noise; same default of 1 as the swarm experience crystals). Valid domain (0, total privacy budget] is single-sourced from federation (validFederationEpsilon / PRIVACY_BUDGET_EPSILON_TOTAL): out-of-domain values are rejected at config load (fail-loud) and again fail-closed at the federation mint/sync entry (PAN-70); lower bound 0.001 approximates the open interval (schemastery has closed domains only)'),
  federationMaxRemoteShare: bNum(0, 1).default(0.5).description('Cap (0~1) on remote-evidence share per key relative to the local ledger: prevents remote flooding from dominating local calibration; 0.5 = at most half-and-half blending'),
  // ─── 纪元 Ι（自我模型） ───
  enableSelfModel: Schema.boolean().default(true).description('Self-model: decayed Beta competence posteriors per (action-kind x scene-bucket), passive bookkeeping consumed by the epistemic gate and introspection'),
  selfModelMinEvidence: bNum(0, 10_000).default(8).description('Minimum evidence n before the self-model may inform the epistemic gate (honest cold start, no fabricated experience)'),
  selfModelHalfLifeH: bNum(0.1, 100_000).default(168).description('Self-model memory half-life in hours: old outcomes decay exponentially, default 168 (one week)'),
  // ─── 纪元 Τ（干预即教育） ───
  enableDemonstrations: Schema.boolean().default(true).description('Intervention-as-education: acceptance-consumed approvals strengthen skill trust, denied approvals feed failure memory (never records credential content — action shape and screen fingerprint only)'),
  // ─── 纪元 Ε（预言引擎） ───
  enableProphecy: Schema.boolean().default(true).description('Prophecy engine: before each autonomy-loop action the world model mints a prediction (expected screen type/effect); after execution the outcome is reconciled and surprise recorded — pure audit bypass, never blocks the action'),
  // ─── 纪元 Β（反驳法院） ───
  enableRefuteCourt: Schema.boolean().default(true).description('Refutation court: before a dangerous dispatch a second brain is asked to REFUTE "target = description" — disagreement blocks (activates only with >=2 brains configured; single-brain deployments degrade to zero behavior)'),
  // ─── 纪元 Ν（探索经济学） ───
  enableProbeEconomy: Schema.boolean().default(true).description('Probe economics: interactivity-probe channel ordering by learned bits-per-cost posteriors (driven by memoized-verdict statistics; off = fixed three-channel descending order, legacy)'),
  // ─── 纪元 W1/W2（执行层四连改 · 集成接线） ───
  autonomyW1Exec: Schema.boolean().default(true).description('W1 exec-layer quad upgrade wiring: buildAutonomyStack injects probe (ExecWorldProbe — only lights up when the physical service is already alive, never spawns) + focus source (origin-tagged, no cross-layer shortcuts); off = pre-wire byte-identical legacy path'),
  autonomyW1RoiRadiusPx: bNum(1, 4096).default(128).description('W1-1 A2: action-point ROI radius in px (normalized by capture short edge), default 128'),
  autonomyW1RoiHammingTolerance: bNum(0, 64).default(2).description('W1-1 A2: ROI region-hash "changed" hamming threshold (distance > this = changed), default 2'),
  autonomyW1FocusShortcutRadius: bNum(0, 1).default(0.01).description('W1-1 A3: focus shortcut radius (normalized distance <= this skips re-dispatch), default 0.01'),
  autonomyW1LargeBboxPx: bNum(1, 4096).default(96).description('W1-1 A4: large-bbox threshold (long edge >= this => word-centroid landing point), default 96'),
  autonomyW1SmallBboxPx: bNum(0, 4096).default(24).description('W1-1 A4: small-bbox threshold (short edge < this => shrink landing toward center), default 24'),
  autonomyW1SmallShrinkRatio: bNum(0, 1).default(0.2).description('W1-1 A4: small-bbox shrink ratio (0.2 = pull 20 percent toward center), default 0.2'),
  autonomyW1WordMaxAreaRatio: bNum(0, 1).default(0.6).description('W1-1 A4: word-element area cap as a fraction of the target bbox (above = treated as the target itself), default 0.6'),
  autonomyW1ClickRetryMax: bNum(0, 64).default(8).description('W1-1 A4: grid retry cap (3x3 minus center = 8 neighbors; 0 disables grid retry), default 8'),
  autonomyW1GridStepRatio: bNum(0, 1).default(0.25).description('W1-1 A4: grid step as a fraction of the target short edge, default 0.25'),
  autonomyW1GridStepMinPx: bNum(0, 512).default(4).description('W1-1 A4: grid step lower bound in px, default 4'),
  autonomyW1GridStepMaxPx: bNum(1, 4096).default(40).description('W1-1 A4: grid step upper bound in px, default 40'),
  autonomyW1SteadyPollMs: bNum(1, 10_000).default(150).description('W1-1 A5: steady-gate poll interval in ms, default 150'),
  autonomyW1SteadyTimeoutMs: bNum(1, 600_000).default(2000).description('W1-1 A5: steady-gate forced-release timeout in ms (records degraded), default 2000'),
  autonomyW1SteadyHamming: bNum(0, 64).default(2).description('W1-1 A5: steady-gate hamming threshold (two consecutive frames <= this = settled), default 2'),
  autonomyW1RowMeansGrid: bNum(1, 8192).default(64).description('W1-1 A5: row-means grid for frameRowmeans, default 64'),
  autonomyW1RowShiftSearchRange: bNum(1, 4096).default(16).description('W1-1 A5: row-shift search range for estimateRowShift, default 16'),
  autonomyW1FrameGate: Schema.boolean().default(true).description('W2-0: perception-gate (C1 act-expectation no-look gating) wiring — buildAutonomyStack injects the local frameHash port (capture -> dhash; failure => null => honest degrade to full perception). Five-fold AND gate keeps only the narrowest benign no-impact class skippable'),
  autonomyW1GateHammingTolerance: bNum(0, 64).default(3).description('W1-3 C1: gate dHash hamming tolerance (same default 3 as worldSnapshot), default 3'),
  autonomyW1GatePollIntervalMs: bNum(1, 60_000).default(250).description('W1-3 C1: wait-watch poll interval in ms, default 250'),
  autonomyW1GatePollMaxMs: bNum(1, 600_000).default(2000).description('W1-3 C1: wait-watch max duration in ms (then advance with a light observation), default 2000'),
  autonomyW1GateMaxConsecutiveSkips: bNum(0, 100).default(1).description('W1-3 C1: max consecutive perception skips before a forced full perception (bounded freshness for terminal-criteria OCR), default 1'),
  vlmZoomVerify: Schema.boolean().default(true).description('W1-8 P3: zoom re-verify verifyClient wiring (registered into the kernel registry as grounding.verifyZoom): low-confidence / small-target / dense-neighborhood groundings get a selective zoom re-grounding + OCR cross-check; off => trigger events degrade to port-absent and pass through'),
  vlmActivePerception: Schema.boolean().default(false).description('Grounding Spine active perception: allow bounded extra ROI grounding passes when candidate labels are missing, ambiguous, or low confidence. Default off preserves the historical single-pass behavior'),
  vlmActiveMaxPasses: bNum(1, 3).default(2).description('Grounding Spine active-perception pass cap (1..3). Consumed only when vlmActivePerception is enabled; default 2'),
  vlmActiveRoiPlanner: Schema.boolean().default(false).description('Frontier Active ROI Planner: opt-in deterministic information-gain selection of shared multi-target grounding crops. Default off preserves the legacy single-target active-perception plan; consumed only when vlmActivePerception is enabled'),
  vlmFoveaFocus: Schema.boolean().default(false).description('Frontier FoveaFocus: opt-in coordinate-cluster density warping with width search and consistency-gated depth refinement. Default off preserves existing active-perception behavior; consumed only when vlmActivePerception is enabled and never treats predictions as facts'),
  vlmFoveaFocusCrossFrame: Schema.boolean().default(false).description('Frontier FoveaFocus cross-frame prior: opt-in per-perception-stream state carried to the next changed frame. Default off preserves existing behavior; consumed only when vlmActivePerception and vlmFoveaFocus are enabled, bound to candidate labels, image dimensions and window-crop geometry, and never treated as fact'),
  vlmConservativeActiveMerge: Schema.boolean().default(false).description('Grounding Spine conservative active merge: opt-in same-label multi-pass arbitration. A secondary detection replaces the primary only when confidence improves by at least 0.15 or a unique local box verifies it; otherwise the primary is retained. Default off preserves legacy replacement and only secret-safe counts are exposed'),
  vlmCandidateScoped: Schema.boolean().default(false).description('Grounding Spine candidate scope: opt-in exact normalized candidate-label filtering before local refinement. Default off preserves historical perception; raw VLM evidence remains separately auditable and only secret-safe filter counts are exposed'),
  vlmCandidateAliases: Schema.string().default('').description('Grounding Spine explicit candidate alias groups as a JSON array of {canonical,aliases}. Empty preserves exact candidate matching; invalid JSON/shape fails soft to no aliases. No fuzzy matching or raw-label rewriting; consumed only when vlmCandidateScoped is enabled'),
  vlmCandidateAliasDuplicateConsolidation: Schema.boolean().default(false).description('Grounding Spine duplicate canonical consolidation: opt-in deterministic merging of repeated VLM detections that resolve to one canonical candidate against exactly one structured UIA box. Default off preserves alias refinement behavior; raw/candidate evidence is never rewritten and only secret-safe counts are exposed'),
  vlmLocalRefinementSufficiency: Schema.boolean().default(false).description('Grounding Spine local-refinement sufficiency: opt-in early stop when every candidate has one VLM detection and one structured local box. Default off preserves historical perception; consumed only when vlmActivePerception is enabled and only secret-safe counts are exposed'),
  vlmLocalGroundingSufficiency: Schema.boolean().default(false).description('Local grounding sufficiency: opt-in skip of the initial VLM grounding pass only when exact-window UIA evidence uniquely and completely covers every candidate with valid high-confidence boxes. Default off preserves the existing VLM path; OCR, ambiguity, missing/extra/unnamed controls, malformed geometry, or low confidence always fall back'),
  vlmOcrAnchorRefinement: Schema.boolean().default(false).description('Grounding Spine OCR anchor refinement: opt-in exact-label geometry anchoring from OCR words even when no interactive role was inferred. Default off preserves historical local-refinement filtering; ambiguous or duplicate labels never move a VLM box and only secret-safe counts are exposed'),
  somSparseBudget: bNum(0, 4096).default(0).description('W1-7 P4: sparse SoM marking budget (Top-K cap); 0 (default) = full marking (OFF — flipping the sparse default changes the existing annotation output surface; keep off until the evidence chain is battle-tested)'),
  // ─── 纪元 W2（第二批器官 · W3-0 集成接线） ───
  vlmProviderTiers: Schema.string().default('').description('W2-8 C2: CSV provider-tier map for the failover pool tier roster (e.g. "ollama=cheap,siliconflow=cheap"; tier = cheap|primary; keys are pool provider ids) feeding the cost-cascade cheap arm; empty (default) = no cheap tier, cascade always abstains (zero behavior change)'),
  vlmCascadeDangerMax: bNum(0, 1).default(0.35).description('W2-8 C2: cost-cascade triage danger ceiling (0~1): danger <= this tries the deterministically-validated cheap arm before the primary; default 0.35 with the wiring-time conservative static factors (medium risk / unfamiliar scene / neutral confidence => danger 0.6) keeps the cascade abstaining (fail-safe: no evidence, no cheapening)'),
  recoveryEfficacyPath: Schema.string().default('').description('W2-5: recovery-efficacy ledger JSON path (atomic tmp+rename): Beta posteriors per (syndrome x root-cause x recovery action) restored on load, auto-persisted on episode close, saved on unload; empty (default) = memory only'),
  // ─── 纪元 W3（第三批器官 · W4-0 集成接线） ───
  enableExploration: Schema.boolean().default(false).description('W4-0: exploration frontier (W3-7 R2) — buildAutonomyStack mints an ExplorationLedger into deps.exploration (UCB frontier advice on the recovery escalate branch + per-step observe bookkeeping); false (default) = port absent, byte-identical legacy escalate path'),
  explorationPersistPath: Schema.string().default('').description('W4-0: exploration-ledger standalone persistence path (JSON, tmp+fsync+rename, never touches checkpoint); empty (default) = memory only (cross-session exploration memory honestly lost)'),
  autonomySteerEnabled: Schema.boolean().default(false).description('W4-0: in-loop living-intent drift consumption (W3-5 H2) — driveLoop asks createSteerSession.maybeCheckAndAsk each step (stepIndex + latest calibrated entropy); a question mints a steer-drift escalation for the model to relay; false (default) = whole section skipped (zero-regression red line)'),
  orchestratorParallel: Schema.boolean().default(false).description('W4-0: start_complex_task ready-layer parallelism (W3-4 G2) — passed through as RunOrchestratorOptions.parallel (actual parallelism still needs a Kahn ready layer with >=2 independent subtasks AND team headroom); false (default) = serial spine, byte-identical'),
  // ─── 纪元 W4（第四批器官 · W5-0 集成接线） ───
  enableReversibilityLanes: Schema.boolean().default(false).description('W4-3 S5: dispatch lanes by reversibility level — click/type/drag tools classify the intent (reversibilityRegistry.classify) BEFORE dispatch: reversible = fast lane, compensable = escrow lane (mint a reversal plan BEFORE approval.beginAttempt on dangerous+token paths; non-enforcement paths annotate only), irreversible = hand control back to the HUMAN (no automated dispatch). Unknown-semantics actions are left to the existing danger-word gate (classification-knowledge absence is not a lane verdict). false (default) = byte-identical legacy path'),
  enableStepAuction: Schema.boolean().default(false).description('W4-7 G5: step-auction market for sub-agents — per-agent maxSteps becomes a shared pool re-auctioned every K charged steps (convergence evidence aggregated from experience crystals by birth-scene fingerprint); false (default) = per-agent maxSteps budgets, byte-identical'),
  stepAuctionBudget: bNum(0, 100_000).default(0).description('W4-7 G5: explicit total step-pool budget for the auction market; 0 (default) = derived from the roster (sum of maxSteps — total budget equivalent to the status quo)'),
  // ─── ΤΕΛ-8a（沙箱栈专属开关 · D-G16① 收口）───
  // 刻意**不设 .default()**（undefined 穿透）：组合根门控为
  // `config.enableSandboxStack ?? config.autonomyEnabled` —— 未设跟随旧门控回退
  //（兼容律），显式 true/false 优先。三态语义全述见 interface 注释。
  enableSandboxStack: Schema.boolean().description('Sandbox stack (rehearse -> consolidate -> replay dojo: 4 tools + 3 event wirings + sandboxLog ledger persistence) root-assembly switch. Tri-state by design (no schema default — unset stays undefined): unset = follow the legacy autonomyEnabled gate (byte-identical compatibility; F2-3 interim gate retired per D-G16-1); explicit true = light up independently of the autonomous loop; explicit false = off regardless of autonomyEnabled (explicit setting wins). Default deployment stays OFF (zero regression)'),
  // ─── ΑΝΒ-7（考核纪律 · 决策 D9 升维）───
  benchDiscipline: Schema.boolean().default(false).description('ANAB-7 (decision D9 upgraded): benchmark discipline — opt-in fail-closed PRE-hoc interception via the host ctx.tools.guard() channel: only plugin tools (50-name closed set, single-sourced with bench/anti-cheat.mjs PLUGIN_TOOL_NAMES) plus host session/meta control-plane tools (host-meta/host-job, e.g. ask_user_question / job_*) may run in this session; host shell / file / run-code and UNKNOWN tools are denied outright (fail-closed: outside the allowlist = blocked). Absent host guard channel degrades honestly (one log line, never throws; enforcement falls back to prompt discipline + post-hoc anti-cheat). Default false = ZERO behavior change. Enabling CHANGES host-session behavior — run the joint-review checklist (C:\\2\\.survey\\practice\\ANAB-7-review.md) first.'),
  benchToolDiet: Schema.boolean().default(false).description('R28 (tool-surface token economics, legislated from the r27 run): per-agent host-tool diet — on every agent/created, hide non-session host tools from the model view via the agent-scoped ctx.tools.restrict({deny}) channel (keep-set = host session/meta control-plane tools + the plugin closed set, single-sourced with benchDiscipline; host shell/file/run-code and other non-session globals are removed from visibility). Cuts the majority of the ~76-tool (~76K chars ≈ 21.8K tokens per turn) definition surface that r27 showed burning TTFT, quota and attention. The restriction is agent-scoped and unwinds with the agent; the agent/created listener is total fail-soft (a throwing listener would veto agent creation — any fault degrades to one log line instead). Host-build roster drift handled honestly via a probe-parse full-surface arm with a hist-anchored per-name roster fallback. Default false = ZERO behavior change.'),
});

// ─── ΑΝΒ-4（D5 缺席披露制度）：配置门控工具册 + 三通道披露的立法面 ───
//
// 病灶（DECISIONS.md §D5 / R5-1 王炸③）：工具面缺席是**静默**的 —— read_text/
// find_text 曾因 enableOcr 缺省关「部署首日即不可达」（六轮 retry 中工具根本不
// 存在），T4 靠 prompt 回声洞假过判据，且**无任何告警**，新部署者不自知。本役
// 裁决 C+B：enableOcr 翻缺省 true（纯能力腿，见上），autonomyEnabled/
// enableElementIdMode 保持 opt-in（安全/资源腿）—— 但无论缺省开或关，「因配置
// 缺席未挂载的工具」必须可被机器看见。本块就是那双眼睛的立法面：
//
//   · CONFIG_GATED_TOOLS：配置门控工具册（单源）—— 每个挂载门 = 键名 + 工具名
//     清单 + 纯 config 视角的挂载谓词。谓词与 src/tools/index.ts 的 if(config.X)
//     挂载点**逐门镜像**（真值语义一致）；新增门控工具时两处同步（执法测试
//     anab4.disclosure 以装配面反哺对账 —— 册上缺席的工具必须在缺席清单里）。
//   · 两个观察函数：predictConfigToolAbsence（医生视角 —— 只有 config 无装配
//     观察，按谓词预测）；observeToolFaceAbsence（组合根视角 —— 拿真实挂载名
//     集对账，连「门开但装配失败」的缺席也能看见）。
//   · 会话披露状态（record/getToolFaceDisclosure）：组合根装配完成时记账，
//     get_metrics / metrics_dashboard 观测面消费（披露通道 c）。
//
// 依赖方向铁律（vlm/index.ts 同款）：config.ts 绝不 import vlm —— env 敏感门
//（ask_screen/vlm_platforms 可被环境变量点亮，config 字面关 ≠ 真缺席）的
// envView 由**调用方**注入（index.ts / doctorRules.core.ts 各自探测）。
export interface ConfigToolGate {
  /** 开启键名（复合门用组合表达式字面量；披露面给部署者看的行动面） */
  readonly key: string;
  /** 该门独占挂载的工具名清单（与 src/tools/index.ts 装配点一一对应） */
  readonly tools: readonly string[];
  /** 纯 config 视角的挂载谓词 —— 与桶内 if(config.X) 真值镜像（绝不 import vlm） */
  readonly mounted: (config: Config) => boolean;
  /** env 敏感门：环境变量/连接单例可点亮（config 字面关 ≠ 真缺席 —— envView 由调用方注入） */
  readonly envSensitive?: boolean;
  /** 缺席披露的定位注记（opt-in 理由 / 缺省姿态） */
  readonly note?: string;
}

/** ΑΝΒ-4：配置门控工具册（单源立法）。谓词逐门镜像 buildAllTools 的挂载 if。 */
export const CONFIG_GATED_TOOLS: readonly ConfigToolGate[] = [
  { key: 'enableOcr', tools: ['read_text', 'find_text'], mounted: c => Boolean(c.enableOcr),
    note: 'ΑΝΒ-4 起缺省 true（纯能力面：本地推理零 API 成本）—— 显式 false 才缺席' },
  { key: 'enableElementIdMode', tools: ['click_element'], mounted: c => Boolean(c.enableElementIdMode),
    note: 'opt-in（D5-C）：UIA 无障碍树通道的资源占用姿态' },
  { key: 'localVisionApi', tools: ['extract_ui_vision'], mounted: c => Boolean(c.localVisionApi),
    note: '端点类门：空串 = 关' },
  { key: 'enableUIMemory', tools: ['remember_ui', 'recall_ui'], mounted: c => Boolean(c.enableUIMemory) },
  { key: 'enableJournal', tools: ['replay_actions', 'what_if'], mounted: c => Boolean(c.enableJournal) },
  { key: 'vlmApiKey(+env)', tools: ['ask_screen', 'vlm_platforms'],
    mounted: c => Boolean(c.vlmApiKey), envSensitive: true,
    note: 'env 敏感门：vlmApiKey 或云脑 env（GLM_API_KEY 等）/连接存档在场即挂载' },
  { key: 'autonomyEnabled', tools: ['autonomous_run', 'autonomy_resume', 'steer_choice', 'steer_answer'],
    mounted: c => Boolean(c.autonomyEnabled),
    note: 'opt-in（D5-C）：自主环缺省不放行 —— 安全姿态由主人显式背书' },
  { key: 'enableInteractivityProbe', tools: ['probe_interactivity'], mounted: c => Boolean(c.enableInteractivityProbe) },
  { key: 'enableOpenUrl', tools: ['open_url'], mounted: c => Boolean(c.enableOpenUrl) },
  { key: 'enableSkillLibrary', tools: ['save_skill', 'match_skill', 'run_skill'], mounted: c => Boolean(c.enableSkillLibrary) },
  { key: 'enableQualityDoctor', tools: ['quality_checkup'], mounted: c => Boolean(c.enableQualityDoctor) },
  { key: 'enableSubAgents', tools: ['swarm_dispatch'], mounted: c => Boolean(c.enableSubAgents) },
  { key: 'enableEnvironmentShaper', tools: ['shape_environment'], mounted: c => Boolean(c.enableEnvironmentShaper) },
  { key: 'enableApprovalGate', tools: ['request_approval', 'grant_approval', 'adjudicate_approval_queue'],
    mounted: c => Boolean(c.enableApprovalGate) },
  { key: 'enableTelemetry', tools: ['get_metrics', 'verify_journal', 'self_diagnose'], mounted: c => Boolean(c.enableTelemetry) },
  { key: 'actionSpineLifecycleDurable', tools: ['execution_recovery'], mounted: c => Boolean(c.actionSpineLifecycleDurable),
    note: 'opt-in：durable lifecycle WAL 开启后才暴露只读执行恢复查询；关闭时零新增工具与输出' },
  { key: 'checkpointPath', tools: ['save_checkpoint'], mounted: c => Boolean(c.checkpointPath),
    note: '端点类门：空串 = 关（快照无处可落）' },
  { key: 'kernelEvolutionEnabled||federationEndpoint', tools: ['federation_sync'],
    mounted: c => Boolean(c.kernelEvolutionEnabled) || c.federationEndpoint !== '',
    note: '复合门：进化语境或显式联邦 opt-in 任一即挂载' },
  { key: 'enableSandboxStack??autonomyEnabled', tools: ['rehearse_chain', 'recall_muscle', 'replay_on_host', 'verify_sandbox_log'],
    mounted: c => Boolean(c.enableSandboxStack ?? c.autonomyEnabled),
    note: '三态门（ΤΕΛ-8a）：未设跟随 autonomyEnabled 旧门控；工具经 applySandboxStack 装配（非桶）' },
];

/** ΑΝΒ-4：一条缺席披露（门 + 实际缺席的工具 + 开键行动面） */
export interface ToolAbsenceEntry {
  /** 开启键名（行动面：把它设 true / 非空即点亮） */
  readonly key: string;
  /** 该门下缺席的工具名（观察面 = 实测未挂载者；预测面 = 册上全集） */
  readonly tools: readonly string[];
  /** 披露时该门的当前开合（开而缺席 = 装配故障线索；关而缺席 = 配置 opt-in） */
  readonly gateOn: boolean;
  /** 定位注记（opt-in 理由等；册上 note 直通） */
  readonly note?: string;
}

/** ΑΝΒ-4：env 敏感门的外部探测面（config.ts 不 import vlm —— 调用方注入） */
export interface ToolAbsenceEnvView {
  /** 云脑连接在场（vlmApiKey/环境变量/连接存档任一）—— 缺省 false（只看 config 字面） */
  readonly vlmLive?: boolean;
}

/** ΑΝΒ-4：预测面缺席（医生视角）—— 纯 config 谓词求值，无装配观察。
 *  env 敏感门在 envView.vlmLive 为真时视为开（config 字面关 + env 在场 = 已挂载）。 */
export function predictConfigToolAbsence(
  config: Config, envView: ToolAbsenceEnvView = {},
): readonly ToolAbsenceEntry[] {
  const out: ToolAbsenceEntry[] = [];
  for (const gate of CONFIG_GATED_TOOLS) {
    const on = gate.envSensitive
      ? gate.mounted(config) || envView.vlmLive === true
      : gate.mounted(config);
    if (!on) out.push({ key: gate.key, tools: gate.tools, gateOn: false, ...(gate.note ? { note: gate.note } : {}) });
  }
  return out;
}

/** ΑΝΒ-4：观察面缺席（组合根视角）—— 拿真实挂载名集对账：册上工具凡不在
 *  mountedNames 即缺席（连「门开但装配失败」也如实可见，gateOn 供分诊）。
 *  extraMounted = 桶外装配面（如 applySandboxStack 的四件演武工具）的挂载名。 */
export function observeToolFaceAbsence(
  mountedNames: ReadonlySet<string> | readonly string[],
  config: Config, envView: ToolAbsenceEnvView = {},
): readonly ToolAbsenceEntry[] {
  const seen = mountedNames instanceof Set ? mountedNames : new Set(mountedNames);
  const out: ToolAbsenceEntry[] = [];
  for (const gate of CONFIG_GATED_TOOLS) {
    const absent = gate.tools.filter(t => !seen.has(t));
    if (absent.length === 0) continue;
    const on = gate.envSensitive
      ? gate.mounted(config) || envView.vlmLive === true
      : gate.mounted(config);
    out.push({ key: gate.key, tools: absent, gateOn: on, ...(gate.note ? { note: gate.note } : {}) });
  }
  return out;
}

/** ΑΝΒ-4：会话工具面披露快照（组合根装配完成时记账；观测面只读消费） */
export interface ToolFaceDisclosure {
  /** 挂载工具总数（组合根观察面） */
  readonly mounted: number;
  /** 缺席工具名全集（缺席清单拍平） */
  readonly absentTools: readonly string[];
  /** 按门分组的缺席清单（键名 + 工具 + 门当前态） */
  readonly absentGates: readonly ToolAbsenceEntry[];
}

/** ΑΝΒ-4：会话披露状态（单睡单账 —— 每次 apply 装配完成时整账重写；披露是
 *  观察不是资源，无需入卸载清单，下次 apply 覆写即无跨会话残留语义）。 */
let toolFaceDisclosure: ToolFaceDisclosure | null = null;

/** ΑΝΒ-4：组合根记账（index.ts 装配完成后调用；防御式绝不抛） */
export function recordToolFaceDisclosure(d: ToolFaceDisclosure): void {
  try { toolFaceDisclosure = d; } catch { /* 披露是旁路义务 */ }
}

/** ΑΝΒ-4：观测面读取（get_metrics / metrics_dashboard 消费；未记账 = null 诚实缺席） */
export function getToolFaceDisclosure(): ToolFaceDisclosure | null {
  return toolFaceDisclosure;
}
