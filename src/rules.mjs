// 归因规则表 —— 纯叶子模块（零内部 import）
//
// 本表是全项目的「事实源」。所有结论必须落到这里的某个 ruleId 上，
// 不允许出现无 ruleId 的结论。
//
// 规则码分段约定（与家族其他项目保持一致的分段思路）：
//   RG001–RG020  归档级差异（条目集合 / 顺序 / 头部）
//   RG021–RG040  条目级差异（元数据 / 内容）
//   RG041–RG060  归因结论（哪个构建因子导致）
//   RG061–RG080  修复建议的可执行性判定

export const CAUSE = {
  /** 构建时间戳未固定 */
  TIMESTAMP: 'timestamp',
  /** 文件属主（uid/gid）未固定 */
  OWNER: 'owner',
  /** 属主名（uname/gname）未固定 */
  OWNER_NAME: 'owner-name',
  /** 权限位（mode）差异 */
  MODE: 'mode',
  /** 打包时的路径前缀不同（如 project-1.0/ vs project-1.1/） */
  PATH_PREFIX: 'path-prefix',
  /** 条目顺序不稳定（打包工具遍历顺序依赖文件系统顺序） */
  ORDER: 'order',
  /** 内容里嵌入了构建机绝对路径 */
  ABSOLUTE_PATH: 'absolute-path',
  /** 内容里嵌入了构建时间（字符串形式） */
  EMBEDDED_TIME: 'embedded-time',
  /** 内容里嵌入了随机/唯一值（uuid、随机 id） */
  EMBEDDED_RANDOM: 'embedded-random',
  /** 内容里嵌入了版本号或 git sha（版本递增导致，非随机） */
  EMBEDDED_VERSION: 'embedded-version',
  /** 内容差异但无法定位到已知模式 */
  CONTENT_UNKNOWN: 'content-unknown',
  /** 条目只在一侧存在 */
  MISSING_ENTRY: 'missing-entry',
  /** gzip 封装参数差异 */
  GZIP_HEADER: 'gzip-header',
  /** 归档格式本身不同 */
  FORMAT: 'format',
};

/** 归因规则表 */
export const RULES = Object.freeze([
  // ---- 归档级差异 ----
  {
    id: 'RG001',
    kind: 'archive',
    cause: CAUSE.MISSING_ENTRY,
    title: '条目集合不一致',
    detail: '两个归档包含的文件条目不同，一侧存在另一侧没有的条目。',
    severity: 'blocking',
    fixable: true,
  },
  {
    id: 'RG002',
    kind: 'archive',
    cause: CAUSE.ORDER,
    title: '条目顺序不一致',
    detail: '条目集合相同但排列顺序不同，通常源于打包工具依赖文件系统遍历顺序而非显式排序。',
    severity: 'blocking',
    fixable: true,
  },
  {
    id: 'RG003',
    kind: 'archive',
    cause: CAUSE.GZIP_HEADER,
    title: 'gzip 封装参数不一致',
    detail: 'gzip 头的 mtime / OS / XFL 字段不同，压缩内容一致但封装层引入了非确定性。',
    severity: 'warning',
    fixable: true,
  },
  {
    id: 'RG004',
    kind: 'archive',
    cause: CAUSE.FORMAT,
    title: '归档格式不一致',
    detail: '两侧的封装格式不同（如一侧 gzip 一侧未压缩），无法做逐条目比较。',
    severity: 'blocking',
    fixable: false,
  },

  // ---- 条目级：元数据 ----
  {
    id: 'RG021',
    kind: 'metadata',
    cause: CAUSE.TIMESTAMP,
    title: 'mtime 差异',
    detail: '条目修改时间不同。构建时间未固定为 SOURCE_DATE_EPOCH 时必然出现。',
    severity: 'warning',
    fixable: true,
  },
  {
    id: 'RG022',
    kind: 'metadata',
    cause: CAUSE.OWNER,
    title: 'uid/gid 差异',
    detail: '条目的属主数字 ID 不同，跨构建机或不同用户下打包必然出现。',
    severity: 'warning',
    fixable: true,
  },
  {
    id: 'RG023',
    kind: 'metadata',
    cause: CAUSE.OWNER_NAME,
    title: 'uname/gname 差异',
    detail: '条目的属主名字符串不同，即使 uid/gid 相同也会破坏字节级一致。',
    severity: 'warning',
    fixable: true,
  },
  {
    id: 'RG024',
    kind: 'metadata',
    cause: CAUSE.MODE,
    title: '权限位差异',
    detail: '条目的 mode 不同，通常来自 umask 环境差异或权限设置未显式声明。',
    severity: 'warning',
    fixable: true,
  },
  {
    id: 'RG025',
    kind: 'metadata',
    cause: CAUSE.PATH_PREFIX,
    title: '路径前缀差异',
    detail: '同样的内容被写入了不同的顶层目录名（如版本号目录），剥离前缀后内容一致。',
    severity: 'info',
    fixable: true,
  },

  // ---- 条目级：内容 ----
  {
    id: 'RG031',
    kind: 'content',
    cause: CAUSE.ABSOLUTE_PATH,
    title: '内容包含构建机绝对路径',
    detail: '文件内容里嵌入了构建机的工作目录路径，这是不可复现的常见主因。',
    severity: 'blocking',
    fixable: true,
  },
  {
    id: 'RG032',
    kind: 'content',
    cause: CAUSE.EMBEDDED_TIME,
    title: '内容包含构建时间',
    detail: '文件内容里嵌入了时间字符串，构建时刻不同即产生差异。',
    severity: 'blocking',
    fixable: true,
  },
  {
    id: 'RG033',
    kind: 'content',
    cause: CAUSE.EMBEDDED_RANDOM,
    title: '内容包含随机/唯一值',
    detail: '文件内容里嵌入了 UUID、随机 id 等每次构建都会变的值。',
    severity: 'blocking',
    fixable: true,
  },
  {
    id: 'RG034',
    kind: 'content',
    cause: CAUSE.EMBEDDED_VERSION,
    title: '内容包含版本标识',
    detail: '文件内容里嵌入了版本号或 commit sha，版本递增本身就会产生差异。',
    severity: 'info',
    fixable: false,
  },
  {
    id: 'RG035',
    kind: 'content',
    cause: CAUSE.CONTENT_UNKNOWN,
    title: '内容差异无法定位到已知模式',
    detail: '文件内容不同，但无法从差异片段中识别出已知的时间/路径/随机/版本模式。',
    severity: 'blocking',
    fixable: false,
  },
]);

/** ruleId → 规则 */
export const RULE_BY_ID = Object.freeze(
  Object.fromEntries(RULES.map((r) => [r.id, Object.freeze(r)])),
);

/** 规则码前缀 → 归因层 */
export const LAYERS = Object.freeze({
  ARCHIVE: 'archive',
  METADATA: 'metadata',
  CONTENT: 'content',
});

/** 所有 ruleId（对账用） */
export const RULE_IDS = Object.freeze(RULES.map((r) => r.id));

/** 严重度枚举 */
export const SEVERITY = Object.freeze({
  BLOCKING: 'blocking',
  WARNING: 'warning',
  INFO: 'info',
});

/** 严重度排序（越靠前越严重） */
export const SEVERITY_ORDER = Object.freeze([SEVERITY.BLOCKING, SEVERITY.WARNING, SEVERITY.INFO]);
