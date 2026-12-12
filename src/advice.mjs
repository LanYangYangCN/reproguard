// 修复建议引擎 —— 纯叶子模块（零内部 import）
//
// 每个归因 cause 对应一组可执行的修复动作。
//
// 关键纪律：建议必须**可执行**，不能是"请检查你的构建脚本"这种废话。
// 每条建议都要给出具体的环境变量或命令参数。

import { CAUSE } from './rules.mjs';

/**
 * 建议表：cause → 建议数组。
 * 每条建议：{ id, title, action, detail, tools[] }
 */
export const ADVICE = Object.freeze({
  [CAUSE.TIMESTAMP]: [
    {
      id: 'AD010',
      title: '固定构建时间戳',
      action: 'export SOURCE_DATE_EPOCH=$(git log -1 --pretty=%ct)',
      detail: '在打包前设置 SOURCE_DATE_EPOCH，GNU tar 会用它覆盖所有条目的 mtime。这是 reproducible-builds 社区的标准做法。',
      tools: ['tar', 'gnu-tar', 'pkg'],
    },
    {
      id: 'AD011',
      title: '打包时显式指定 mtime',
      action: 'tar --mtime="@${SOURCE_DATE_EPOCH}" --sort=name -cf dist.tar .',
      detail: '无法设置环境变量时，用 --mtime 直接指定；--sort=name 同时消除条目顺序差异。',
      tools: ['tar', 'gnu-tar'],
    },
  ],
  [CAUSE.OWNER]: [
    {
      id: 'AD020',
      title: '归一化属主数字 ID',
      action: 'tar --owner=0 --group=0 --numeric-owner -cf dist.tar .',
      detail: '--owner/--group 把属主固定为 root(0:0)，--numeric-owner 阻止 tar 写入用户名（避免触发 RG023）。',
      tools: ['tar', 'gnu-tar'],
    },
  ],
  [CAUSE.OWNER_NAME]: [
    {
      id: 'AD021',
      title: '只写数字属主',
      action: 'tar --numeric-owner --owner=0 --group=0 -cf dist.tar .',
      detail: '--numeric-owner 让 tar 只存 uid/gid 数字而不存 uname/gname 字符串。',
      tools: ['tar', 'gnu-tar'],
    },
  ],
  [CAUSE.MODE]: [
    {
      id: 'AD022',
      title: '固定权限位',
      action: 'find . -type f -exec chmod 0644 {} + && find . -type d -exec chmod 0755 {} +',
      detail: '打包前显式设置权限位，或用 umask 固定：umask 022。',
      tools: ['coreutils'],
    },
  ],
  [CAUSE.PATH_PREFIX]: [
    {
      id: 'AD023',
      title: '统一顶层目录名',
      action: 'tar --transform "s|^\\./${PKG}-${VERSION}|./|" -cf dist.tar .',
      detail: '若两个版本的顶层目录名不同（常见于按版本号命名的目录），用 --transform 重写为固定名字。',
      tools: ['tar', 'gnu-tar'],
    },
  ],
  [CAUSE.ORDER]: [
    {
      id: 'AD024',
      title: '按名字排序打包',
      action: 'tar --sort=name -cf dist.tar .',
      detail: '--sort=name 让 tar 按名字排序而非文件系统遍历顺序，消除顺序差异。',
      tools: ['tar', 'gnu-tar'],
    },
    {
      id: 'AD025',
      title: '显式传入文件列表',
      action: 'find . -type f -print0 | sort -z | xargs -0 tar --null -T - -cf dist.tar',
      detail: '把排序后的文件列表喂给 tar（-T -），适用于不支持 --sort 的 BSD tar。',
      tools: ['tar', 'bsd-tar', 'coreutils', 'findutils'],
    },
  ],
  [CAUSE.ABSOLUTE_PATH]: [
    {
      id: 'AD030',
      title: '消除构建机绝对路径',
      action: 'export PWD=/nonexistent && cd "$(mktemp -d)" && tar -C "$SRCDIR" -cf dist.tar .',
      detail: '许多工具会把编译期的绝对路径写进产物（如 __FILE__ 宏、调试信息、嵌入的配置文件路径）。用 -C 指定相对根、或把工作目录设为固定值。',
      tools: ['tar', 'gcc', 'cmake'],
    },
    {
      id: 'AD031',
      title: '启用路径重映射',
      action: 'export CFLAGS="-ffile-prefix-map=${PWD}=." && export RUSTFLAGS="--remap-path-prefix=${PWD}=."',
      detail: '编译器支持路径重映射时，把源码绝对路径映射为相对路径，从根上消除嵌入路径。',
      tools: ['gcc', 'clang', 'rustc'],
    },
  ],
  [CAUSE.EMBEDDED_TIME]: [
    {
      id: 'AD032',
      title: '让构建工具使用固定时间',
      action: 'export SOURCE_DATE_EPOCH=$(git log -1 --pretty=%ct)',
      detail: '多数构建系统（Go、Rust、Python setuptools_scm 等）会主动读取 SOURCE_DATE_EPOCH 来替换内置时间戳。',
      tools: ['go', 'rust', 'python'],
    },
  ],
  [CAUSE.EMBEDDED_RANDOM]: [
    {
      id: 'AD033',
      title: '替换随机值来源',
      action: 'export PYTHONHASHSEED=0 && export UUID_NAMESPACE=fixed && unset SOURCE_RANDOM',
      detail: '随机 id / UUID 写入产物前需要改为确定性生成（如从内容哈希派生），而不是简单设置环境变量——本条建议需要按具体语言改造生成逻辑。',
      tools: ['python', 'java', 'go'],
    },
  ],
  [CAUSE.EMBEDDED_VERSION]: [
    {
      id: 'AD034',
      title: '确认版本递增是预期行为',
      action: 'git log -1 --pretty=%H',
      detail: '内容里嵌入的版本号或 commit sha 随版本递增是**预期行为**，不是不可复现缺陷。建议把该条目列入归一化忽略清单，而不是强行消除。',
      tools: ['git'],
    },
  ],
  [CAUSE.MISSING_ENTRY]: [
    {
      id: 'AD040',
      title: '对齐文件清单',
      action: 'diff <(tar -tf a.tar | sort) <(tar -tf b.tar | sort)',
      detail: '先用上面的命令看清缺失的是哪些文件，再判断是构建产物不完整，还是打包时用了不同的文件筛选规则（如 .gitignore / npmignore / MANIFEST.in）。',
      tools: ['tar', 'diff'],
    },
  ],
  [CAUSE.CONTENT_UNKNOWN]: [
    {
      id: 'AD041',
      title: '定位差异字节',
      action: 'reproguard diff a.tar b.tar --content-detail',
      detail: '用本工具的 --content-detail 查看差异片段的字节偏移与可读摘录，据此判断差异来源。本工具已尽力匹配已知模式，仍无法识别时通常意味着产物里含有编译后的二进制代码段或第三方库的版本串。',
      tools: ['reproguard'],
    },
  ],
  [CAUSE.GZIP_HEADER]: [
    {
      id: 'AD042',
      title: '固定 gzip 封装参数',
      action: 'gzip -n -9 dist.tar',
      detail: '-n 参数让 gzip 不写入原文件名与时间戳，使压缩层可复现。',
      tools: ['gzip'],
    },
  ],
  [CAUSE.FORMAT]: [
    {
      id: 'AD043',
      title: '统一归档封装格式',
      action: 'gzip -n -9 dist.tar',
      detail: '两侧封装格式不同，无法做逐条目比较。先统一为同一种格式再比。',
      tools: ['gzip', 'tar'],
    },
  ],
});

/**
 * 为一批 finding 生成建议。
 *
 * @param {Array} findings
 * @returns {Array<{adviceId, cause, title, action, detail, tools, matched}>}
 */
export function advise(findings) {
  const byCause = new Map();
  for (const f of findings) {
    if (!byCause.has(f.cause)) byCause.set(f.cause, []);
    byCause.get(f.cause).push(f);
  }

  const out = [];
  for (const [cause, matched] of byCause) {
    const list = ADVICE[cause];
    if (!list || list.length === 0) continue;
    for (const a of list) {
      out.push({
        adviceId: a.id,
        cause,
        title: a.title,
        action: a.action,
        detail: a.detail,
        tools: a.tools,
        matched: matched.length,
        samplePaths: matched.slice(0, 3).map((f) => f.path).filter(Boolean),
      });
    }
  }
  return out;
}

/** 全部建议码（对账用） */
export const ADVICE_IDS = Object.freeze(
  Object.values(ADVICE).flat().map((a) => a.id).sort(),
);
