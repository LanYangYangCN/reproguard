# reproguard

> 构建产物不可复现性的**差异归因器**：不只告诉你「两个产物不一样」，
> 而是告诉你「**是哪个构建因素导致的、该改什么**」。

零运行时依赖（只用 Node 内置模块），MIT，离线可跑。

---

## 1. 为什么需要它

可复现构建（reproducible builds）已经有一批成熟工具，但它们都停在**观察**层：

| 工具 | 回答的问题 | 输出 |
|---|---|---|
| `rebuilderd` | 这个包能否被独立重建成功？ | 是 / 否 |
| `diffoscope` | 两份产物**哪里**不一样？ | 人类可读的差异转储 |
| `vessel` | 两个容器镜像哪里不一样？ | 差异报告 |
| `go-build-fingerprint` | 这个二进制的归一化指纹是什么？ | 哈希 |

开发者真正卡住的是下一层：

> 我知道产物不一样了 —— **是哪个构建因素导致的？我该改什么？**

`reproguard` 补的就是这一层。它把每条差异归因到**具体成因**
（时间戳 / 属主 / 权限 / 顺序 / 路径前缀 / 嵌入的绝对路径 / 嵌入的时间 / 随机值），
并给出**可复制粘贴的修复命令**。

### 一个真实对比

`diffoscope` 对同一对归档会输出「这两个文件第 13 字节起内容不同」；
`reproguard` 输出的是：

```
### RG031 内容包含构建机绝对路径
- 条目：config.json
- 证据：pattern=path，confidence=certain，diffRuns=1，firstOffset=13，
        excerpt="/home/alice/work/project/src"

## 修复建议
### AD031 启用路径重映射
export CFLAGS="-ffile-prefix-map=${PWD}=." && export RUSTFLAGS="--remap-path-prefix=${PWD}=."
```

---

## 2. 快速开始

需要 Node.js ≥ 20.11。**无需 `npm install`**（零依赖）。

```bash
git clone <this-repo> reproguard
cd reproguard
node examples/make-fixtures.mjs     # 生成示例归档
node bin/reproguard.mjs diff examples/fixtures/identical.tar examples/fixtures/identical-copy.tar
```

输出：

```
# reproguard 归因报告

结论：可复现（归一化后完全一致）

归档 A：3 个条目，封装 none
归档 B：3 个条目，封装 none
差异条数：0

未发现差异。
```

退出码 `0`。

再试一个真的不可复现的例子（内容里嵌了不同的构建机路径）：

```bash
node bin/reproguard.mjs diff examples/fixtures/abs-path-a.tar examples/fixtures/abs-path-b.tar
```

输出（节选）：

```
结论：不可复现（差异已归因）

## 差异归因汇总

| 成因 | 条数 | 说明 |
| --- | ---: | --- |
| absolute-path | 1 | 内容包含构建机绝对路径 |

## 差异明细

### RG031 内容包含构建机绝对路径

- 层级：content｜严重度：阻断（blocking）｜成因：absolute-path
- 条目：config.json
- 现象：内容差异归因为「内容包含构建机绝对路径」：匹配绝对路径：/home/alice/work/project/src
- 证据：pattern=path，confidence=certain，diffRuns=1，firstOffset=13，excerpt="/home/alice/work/project/src"

## 修复建议

### AD030 消除构建机绝对路径

- 建议动作：

```bash
export PWD=/nonexistent && cd "$(mktemp -d)" && tar -C "$SRCDIR" -cf dist.tar .
```
```

退出码 `1`。

---

## 3. 命令

```bash
reproguard diff <A.tar> <B.tar> [选项]     # 比较两份归档并归因差异
reproguard rules                          # 列出全部归因规则码
reproguard advice                         # 列出全部修复建议码
reproguard policy                         # 列出归一化策略字段与默认值
```

### diff 选项

| 选项 | 作用 |
|---|---|
| `--json` | 输出 JSON 报告 |
| `--summary` | 只输出一行摘要（CI 日志用） |
| `--no-content` | 跳过内容比较（只看条目集合与元数据） |
| `--ignore-mtime` | 忽略 mtime 差异 |
| `--no-ignore-mtime` | **不**忽略 mtime 差异（严格模式） |
| `--ignore-owner` | 忽略 uid/gid 差异 |
| `--no-ignore-owner` | 不忽略 uid/gid 差异 |
| `--ignore-owner-name` | 忽略 uname/gname 差异 |
| `--ignore-mode` | 忽略 mode 差异 |
| `--ignore-order` | 忽略条目顺序差异 |
| `--no-strip-prefix` | 不剥离公共路径前缀 |
| `--check-gzip-header` | 比较 gzip 头部参数（默认忽略） |
| `--max-findings <n>` | 最多输出多少条差异（默认 200） |

### 退出码

| 码 | 含义 |
|---|---|
| `0` | 可复现（归一化后无差异） |
| `1` | 发现不可复现差异（且已归因） |
| `2` | 用法错误 / 文件不可读 |
| `3` | 存在差异但归因不完整，**或**归档不可信（截断/校验和错）→ 弃权 |

**为什么单独设 `3`**：把「确实不同」和「不同但不知道为什么不同」混成一个红，
会让开发者去修一个可能不存在的问题。而「归档损坏」被报成「可复现」
是最危险的失败模式 —— 一个什么都没比较的归档，CI 门禁却在它上面放行。

---

## 4. 归因规则码

| ruleId | 层 | 成因 | 严重度 | 标题 |
| --- | --- | --- | --- | --- |
| RG001 | archive | missing-entry | blocking | 条目集合不一致 |
| RG002 | archive | order | blocking | 条目顺序不一致 |
| RG003 | archive | gzip-header | warning | gzip 封装参数不一致 |
| RG004 | archive | format | blocking | 归档格式不一致 |
| RG021 | metadata | timestamp | warning | mtime 差异 |
| RG022 | metadata | owner | warning | uid/gid 差异 |
| RG023 | metadata | owner-name | warning | uname/gname 差异 |
| RG024 | metadata | mode | warning | 权限位差异 |
| RG025 | metadata | path-prefix | info | 路径前缀差异 |
| RG031 | content | absolute-path | blocking | 内容包含构建机绝对路径 |
| RG032 | content | embedded-time | blocking | 内容包含构建时间 |
| RG033 | content | embedded-random | blocking | 内容包含随机/唯一值 |
| RG034 | content | embedded-version | info | 内容包含版本标识 |
| RG035 | content | content-unknown | blocking | 内容差异无法定位到已知模式 |

共 14 条。

**分段约定**：`RG001–RG020` 归档级 ／ `RG021–RG040` 条目级 ／ `RG041–RG060` 归因结论
（当前归因结论直接复用条目级码，未单独占段）。规则码由 `test/core.test.mjs` 锁死格式。

---

## 5. 修复建议码

| adviceId | 成因 | 标题 | 动作 |
| --- | --- | --- | --- |
| AD010 | timestamp | 固定构建时间戳 | `export SOURCE_DATE_EPOCH=$(git log -1 --pretty=%ct)` |
| AD011 | timestamp | 打包时显式指定 mtime | `tar --mtime="@${SOURCE_DATE_EPOCH}" --sort=name -cf dist.tar .` |
| AD020 | owner | 归一化属主数字 ID | `tar --owner=0 --group=0 --numeric-owner -cf dist.tar .` |
| AD021 | owner-name | 只写数字属主 | `tar --numeric-owner --owner=0 --group=0 -cf dist.tar .` |
| AD022 | mode | 固定权限位 | `find . -type f -exec chmod 0644 {} + && find . -type d -exec chmod 0755 {} +` |
| AD023 | path-prefix | 统一顶层目录名 | `tar --transform "s|^\./${PKG}-${VERSION}|./|" -cf dist.tar .` |
| AD024 | order | 按名字排序打包 | `tar --sort=name -cf dist.tar .` |
| AD025 | order | 显式传入文件列表 | `find . -type f -print0 \| sort -z \| xargs -0 tar --null -T - -cf dist.tar` |
| AD030 | absolute-path | 消除构建机绝对路径 | `export PWD=/nonexistent && cd "$(mktemp -d)" && tar -C "$SRCDIR" -cf dist.tar .` |
| AD031 | absolute-path | 启用路径重映射 | `export CFLAGS="-ffile-prefix-map=${PWD}=." && export RUSTFLAGS="--remap-path-prefix=${PWD}=."` |
| AD032 | embedded-time | 让构建工具使用固定时间 | `export SOURCE_DATE_EPOCH=$(git log -1 --pretty=%ct)` |
| AD033 | embedded-random | 替换随机值来源 | `export PYTHONHASHSEED=0 && export UUID_NAMESPACE=fixed && unset SOURCE_RANDOM` |
| AD034 | embedded-version | 确认版本递增是预期行为 | `git log -1 --pretty=%H` |
| AD040 | missing-entry | 对齐文件清单 | `diff <(tar -tf a.tar \| sort) <(tar -tf b.tar \| sort)` |
| AD041 | content-unknown | 定位差异字节 | `reproguard diff a.tar b.tar --content-detail` |
| AD042 | gzip-header | 固定 gzip 封装参数 | `gzip -n -9 dist.tar` |
| AD043 | format | 统一归档封装格式 | `gzip -n -9 dist.tar` |

每条建议的 `action` 都是可直接执行的命令，不是「请检查你的构建脚本」这种空话
（`scripts/check-rules-sync.mjs` 会校验 action 长度，防止退化成空话）。

---

## 6. 归一化策略

「可复现」不是客观事实，取决于**你认为什么应该一致**。所以策略是显式的：

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| ignoreMtime | true | 忽略 mtime 差异 |
| ignoreOwner | true | 忽略 uid/gid 差异 |
| ignoreOwnerName | true | 忽略 uname/gname 差异 |
| ignoreMode | false | 忽略 mode 差异 |
| ignoreOrder | false | 忽略条目顺序差异 |
| stripCommonPrefix | true | 剥离公共路径前缀 |
| normalizePathSeparators | true | 归一化路径分隔符 |
| ignoreGzipHeader | true | 忽略 gzip 头部差异 |

共 8 个字段。

### 默认值的代价（诚实声明）

`ignoreMtime` 默认为 `true`，意味着**只有 mtime 差异时会报 `reproducible`**。
这是有意的取舍：mtime 是最常见的噪音，默认报出来会让所有用户第一眼就被淹，
然后整个工具被忽略（误报率比漏报率更致命）。

但这必须能被关掉：

```bash
node bin/reproguard.mjs diff examples/fixtures/mtime-a.tar examples/fixtures/mtime-b.tar --no-ignore-mtime
```

输出（节选）：

```
| timestamp | 1 | mtime 差异 |
```

退出码 `1`。

---

## 7. 编程接口

```js
import { attribute, renderReport, advise } from 'reproguard';
import { readFileSync } from 'node:fs';

const a = readFileSync('build-a.tar.gz');
const b = readFileSync('build-b.tar.gz');

const result = attribute(a, b, {
  policy: { ignoreMtime: false },   // 严格模式
  maxFindings: 50,
});

console.log(result.verdict);        // 'reproducible' | 'different' | 'unattributed' | 'no-data'
console.log(result.findings[0].ruleId);  // 'RG031'
console.log(renderReport(result));  // 人读的报告
console.log(advise(result.findings));    // 修复建议数组
```

`attribute()` 的返回值：

```js
{
  verdict,        // 证据层结论
  findings,       // 差异层：每条含 ruleId / cause / severity / evidence
  summary,        // 统计：byCause / bySeverity / truncated / fatalIssues
  warnings,       // 解析警告
  policy,         // 生效的归一化策略
  archives: { a: { encoding, entries }, b: { ... } },
}
```

---

## 8. CI 集成

```yaml
# .github/workflows/reproducible.yml
name: reproducible
on: [push]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '20' }
      - name: 构建两次
        run: |
          export SOURCE_DATE_EPOCH=$(git log -1 --pretty=%ct)
          ./build.sh && mv dist dist-a
          ./build.sh && mv dist dist-b
      - name: 打包
        run: |
          tar --sort=name --mtime="@$SOURCE_DATE_EPOCH" --owner=0 --group=0 \
              --numeric-owner -cf a.tar -C dist-a .
          tar --sort=name --mtime="@$SOURCE_DATE_EPOCH" --owner=0 --group=0 \
              --numeric-owner -cf b.tar -C dist-b .
      - name: 归因
        run: node bin/reproguard.mjs diff a.tar b.tar
```

退出码 `1` 会让 job 失败；`3` 会失败并提示「证据不足」而不是「确认不可复现」。

---

## 9. 测试与自检

```bash
npm test          # 87 个测试用例
npm run demo      # 10 个场景，37 项断言
npm run sync      # README ↔ 代码对账（规则码/建议码/策略字段/退出码/用例数/断言数）
npm run fixtures  # 重新生成示例归档
```

`npm run sync` 会实跑 `npm test` 与 `npm run demo` 统计真实数量，
再与 README 里写的数字比对 —— 数字对不上就报红，防止文档腐化。

---

## 10. 已知限制

1. **不支持稀疏文件**：GNU sparse header 会退化成普通文件，size 可能不准。
2. **不支持 zstd / xz / bzip2**：只认 gzip 与 zlib，其余按未压缩处理（解析失败 → 弃权，不会误判为可复现）。
3. **不解析二进制内部结构**：不像 `diffoscope` 那样反汇编 ELF。二进制内容差异通常归因到 `RG035`。
4. **不做语义等价判断**：字节不同但语义相同的 JSON 会被报为差异。
5. **非流式**：内存占用与归档大小成正比，>1GB 的归档会很吃内存。
6. **gzip 头默认不比较**：需要时用 `--check-gzip-header`。

---

## 11. 与竞品的差异化

| 维度 | rebuilderd | diffoscope | vessel | reproguard |
|---|---|---|---|---|
| 主要问题 | 能否重建成功 | 哪里不同 | 镜像层差异 | **哪个构建因子导致** |
| 输出 | 是/否 + 状态表 | 差异转储 | 差异报告 | **成因 + 可执行修复命令** |
| 依赖 | Rust + 特权 | Python3 + libarchive + 外部命令 | Python + skopeo/umoci | **零依赖 Node** |
| 离线 | 需服务端 | 是 | 需 Docker | **是** |
| 弃权语义 | 无 | 无 | 无 | **有（退出码 3）** |

**核心差异**：别人给「差异列表」，`reproguard` 给「成因归因 + 修复动作」。

---

## 12. 许可

MIT。见 [LICENSE](LICENSE)。架构说明见 [ARCHITECTURE.md](ARCHITECTURE.md)。
