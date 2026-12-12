# 架构说明

## 1. 要解决的问题

构建产物的可复现性（reproducible builds）领域已经有一批成熟工具：

| 工具 | 回答的问题 | 输出 |
|---|---|---|
| `rebuilderd` | 这个包能不能被独立重建成功？ | 是 / 否 |
| `diffoscope` | 两份产物**哪里**不一样？ | 人类可读的差异转储 |
| `vessel` | 两个容器镜像哪里不一样？ | 差异报告 |
| `go-build-fingerprint` | 这个二进制的归一化指纹是什么？ | 哈希 |

它们都停在「**观察**」这一层：告诉你「这两个文件不同」「这两处字节不同」。

但开发者真正卡住的地方是下一层：

> 我知道产物不一样了，**是哪个构建因素导致的？我该改什么？**

`reproguard` 补的就是这一层 —— 从**差异列表**跃迁到**成因归因 + 修复动作**。

## 2. 归因模型

### 2.1 两层结论

```
证据层 verdict（只报一个）
├── reproducible    归一化后完全一致
├── different       存在差异，且每条差异都归因到已知成因
├── unattributed    存在差异，但至少一条无法定位成因
└── no-data         归档不可信（截断/校验和错/解析出 0 条目）→ 弃权

差异层 findings（报多条）
└── 每条 = ruleId + cause + severity + 证据（路径/字节偏移/摘录）
```

**为什么分两层**：把「确实不同」和「不同但不知道为什么不同」混成一个红，
会让开发者去修一个可能根本不存在的问题。`unattributed` 是诚实地说"我看到了差异，
但归因不到已知模式"，而不是假装归因成功。

### 2.2 成因分类（cause）

| cause | 含义 | 典型来源 |
|---|---|---|
| `timestamp` | 时间戳未固定 | 未设 `SOURCE_DATE_EPOCH` |
| `owner` | uid/gid 未固定 | 不同构建机用户 |
| `owner-name` | uname/gname 未固定 | 未用 `--numeric-owner` |
| `mode` | 权限位差异 | umask 环境不同 |
| `path-prefix` | 顶层目录名不同 | 按版本号命名目录 |
| `order` | 条目顺序不稳定 | 依赖文件系统遍历顺序 |
| `absolute-path` | 内容含构建机路径 | `__FILE__`、调试信息 |
| `embedded-time` | 内容含构建时间 | 构建脚本写入时间戳 |
| `embedded-random` | 内容含随机值 | UUID、随机 id |
| `embedded-version` | 内容含版本号 | 版本递增（**预期行为**） |
| `content-unknown` | 内容差异无法定位 | 编译后二进制代码段 |
| `missing-entry` | 条目只在一侧 | 文件清单不一致 |
| `gzip-header` | gzip 封装参数不同 | `gzip` 未加 `-n` |
| `format` | 封装格式不同 | 一侧 gzip 一侧裸 tar |

### 2.3 严重度

- `blocking` —— 真的不可复现，且通常可修（路径/时间/随机/缺失）
- `warning` —— 元数据层面的不一致（mtime/属主/权限/gzip 头）
- `info` —— 通常属预期行为（版本号、路径前缀）

严重度决定排序，也决定 CI 门禁策略：可以只对 `blocking` 失败。

## 3. 归一化策略的立场

「可复现」不是一个客观事实，取决于**你认为什么应该一致**。
所以本工具把策略显式化（`DEFAULT_POLICY`），并且把默认值当成一个**需要辩护的立场**：

| 字段 | 默认 | 理由 |
|---|---|---|
| `ignoreMtime` | **true** | 构建时间是最常见的噪音，`SOURCE_DATE_EPOCH` 是标准解法；默认报出来会让所有用户第一眼就被淹 |
| `ignoreOwner` | **true** | 跨机构建必然不同，几乎总是无害 |
| `ignoreOwnerName` | **true** | 同上 |
| `ignoreMode` | **false** | 权限位影响产物能否直接运行/读取，默认必须看见 |
| `ignoreOrder` | **false** | 顺序影响字节级一致与增量更新效率，且修起来很便宜（`--sort=name`） |
| `stripCommonPrefix` | **true** | 版本号目录名不同不该淹没真正的差异 |
| `ignoreGzipHeader` | **true** | 压缩层参数默认不算问题，但可用 `--check-gzip-header` 打开 |

**注意默认忽略 mtime 的代价**：`reproguard diff a.tar b.tar` 在只有 mtime 差异时
会报 `reproducible`。这是**有意的**（否则信噪比太差），但必须能被关掉：
`--no-ignore-mtime`。README 里对此有明确说明，不隐瞒。

## 4. 模块分层

```
src/
├── tar.mjs          纯叶子：tar 字节流 → 条目列表（含 GNU/PAX 扩展头）
├── gzip.mjs         纯叶子：魔数识别 + 解压 + gzip 头字段读取
├── normalize.mjs    纯叶子：归一化策略 / 路径前缀 / 内容指纹
├── rules.mjs        纯叶子：归因规则表（全项目事实源）
├── patterns.mjs     纯叶子：差异定位 + 字节级模式识别
├── advice.mjs       纯叶子：成因 → 可执行修复动作
├── attribute.mjs    编排：读归档 → 归一化 → 逐条目比较 → 归因 → verdict
├── report.mjs       编排：归因结果 → 文本 / JSON / 单行摘要
├── cli.mjs          编排：参数解析 → 调用 → 退出码
└── index.mjs        公开出口
```

**依赖方向严格单向**：

```
tar/gzip/normalize/rules/patterns/advice   （叶子，零内部 import）
        ↓
    attribute
        ↓
     report / cli
        ↓
      index
```

叶子模块之间**互不 import**，所以任何一个都能被单独测试、单独替换。

## 5. 三个关键实现决策

### 5.1 不盲猜 raw deflate

`decompress()` 只识别有魔数的格式（gzip `1f 8b`、zlib）。

**为什么不猜 raw deflate**：raw deflate 没有魔数，对任意字节串都可能有小概率
「解压成功」并产出垃圾。实测 `root=/home/alice/proj/src` 这样的普通文本就会命中 ——
tar 解析出 0 条目，归档被误判成「可复现」。这是最危险的失败模式：
**一个什么都没比较的归档，被报成"可复现"**。

### 5.2 差异定位要扩展到 token 边界

`diffRanges()` 给出的是**字节级**差异块。对
`built at 1700000000 end` vs `built at 1700000123 end`，
字节级差异只是 `"00"` vs `"123"` —— 而 `"00"` 既不是时间戳也不是路径，模式识别必然失败。

所以 `tokenDiffRanges()` 会把差异块在**原始 buffer** 上向两侧扩展到分隔符边界，
拿到完整的 `"1700000000"` 才能匹配。

分隔符集合刻意**不含** `/ . - _ :` —— 它们是路径、版本号、UUID、ISO 时间的合法组成部分。

### 5.3 顺序比较必须用原始索引

`normalizeEntries()` 会按名字排序条目（便于逐条目配对），
但**顺序差异的比较必须用归档里的原始位置**（`originalIndex`）。

如果用排序后的顺序去比较顺序，永远得到「顺序相同」——
拿分析产物当基准，等于拿答案对答案。

## 6. 已知限制（诚实声明）

1. **不支持稀疏文件**。GNU sparse header 会退化成普通文件，size 可能不准。
2. **不支持 zstd / xz / bzip2**。只认 gzip 与 zlib，其余按未压缩处理（会解析失败 → 弃权）。
3. **不解析二进制内部结构**。不像 `diffoscope` 那样反汇编 ELF、解包 PDF；
   本工具只看条目级与字节级。二进制产物的内容差异通常归因到 `content-unknown`。
4. **不做内容语义等价判断**。两个字节不同但语义相同的 JSON 会被报为差异。
5. **单文件内存占用与归档大小成正比**。没有流式解析，大归档（>1GB）会吃内存。
6. **gzip 头默认不比较**。需要时显式 `--check-gzip-header`。

## 7. 测试策略

- `test/tar.test.mjs` —— tar 解析器：块对齐、GNU long name、PAX、base-256、截断/校验和检测
- `test/attribute.test.mjs` —— 归因核心：**每个结论断言到具体 ruleId**
- `test/core.test.mjs` —— 归一化/模式/建议/报告/CLI + 三条回归测试
- `examples/demo.mjs` —— 10 个场景 37 条断言，全部断言到 ruleId 或 verdict 枚举值
- `scripts/check-rules-sync.mjs` —— README ↔ 代码对账（规则码、建议码、策略字段、用例数）

**回归测试对应今天挖出的三个真 bug**：

1. raw deflate 误判 → 非归档输入被判"可复现"
2. 顺序基准取排序后顺序 → 顺序差异永远检测不到
3. 公共前缀算法以「第一个条目段数减一」定界 → 目录条目开头时前缀退化成空 → 6 条缺失误报
