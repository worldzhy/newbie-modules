# ADR-092: 知识抓取有界，解析线性

状态：已采纳
日期：2026-12-21
归属：registry 模块（security-evaluation 知识采集边界）
Supersedes: 无。补足 ADR-039 的采集边界（原契约只管超时与去重）

## 背景

round112 R112-05：daily intel job 在 API 进程内顺序拉取外部源，同一进程还要服务 HTTP 请求，因此"读多少字节"和"扫多少遍"都是可用性契约，不是实现细节。旧实现两处都没守：

1. `fetchText` / `fetchJson` 用 `response.text()` / `response.json()` 一次性读完响应体，没有任何字节上限。任一源返回超大或永不结束的响应，采集进程就按上游给的体积吃内存。
2. RSS item 切分用 `<item(?:\s[^>]*)?>[\s\S]*?<\/item>`：惰性匹配在遇到未闭合的 `<item>` 时，会从每个开启位置重新扫到文档末尾，未闭合开启标签数 × 文档长度为二次方。实测（node）：400 KB 未闭合 `<item>` 宿主机 6.8 s、宿主容器 13.9 s；而 1.6 MB 结构良好的 feed 只需 1 ms。`parseRssItems` 同步执行在事件循环上，一次误配或构造的 feed 就能冻结整个 API。

同仓对照：web-origin 归属核验的抓取早已设 4096 字节上限（宿主 `src/application/security-evaluation/web-origin-verification-fetch-access.ts`），knowledge 路径违反同一纪律。

## 决策

### D1. 出站响应在读取时卡上限，且只有一条读取路径

`http.util` 是 knowledge 唯一的出站通道。`fetchText` 改为流式读取（`body.getReader()` + `TextDecoder`），累计字节超过 `MAX_RESPONSE_BYTES`（8 MiB）立刻 `reader.cancel()` 并抛 `SourceHttpError`；`fetchJson` 复用 `fetchText` 再解析，不另开一条无上限的路径。

上限取 8 MiB 的依据：当前最大上游是 CISA KEV 目录（实测 ~2 MiB），GitHub advisory 单页 ~0.8 MiB，AWS bulletins feed ~37 KB；8 MiB 留 4 倍余量，同时把"单次采集事件循环占用"限制在可控范围。上限是共享常量，新增 adapter 不需要各自声明。

### D2. RSS 解析单次前向扫描

`parseRssItems` 改为手写扫描器：`nextTag` 从游标取下一个元素标签（跳过注释、CDATA 与声明；文本里散落的 `<` 不算标签），`findTag` 用谓词找首个匹配标签，item 边界与字段提取都只向前推进，任何输入下总工作量 O(n)，不再有回溯。

行为按旧实现对齐，不做顺手改动：`<item>` 名区分大小写、item 内字段名大小写不敏感、同一字段首次出现胜出、未闭合 item 结束列表（保留之前的完整 item，不吞掉后文）、CDATA 解包与 trim 不变。以四个线上 feed（AWS bulletins / GitHub security blog / The Hacker News / FreeBuf）对照旧实现，逐字段输出完全一致（27 / 10 / 50 / 20 条）。

不引入 XML 解析依赖：消费的 feed 结构稳定，扫描器已覆盖所需子集；引入依赖会扩大模块的攻击面与维护面，却换不来对上述两条边界更强的保证。

## 影响

- `knowledge/adapters/http.util.ts`：流式读取 + `MAX_RESPONSE_BYTES`（导出给测试）+ `fetchJson` 复用。
- `knowledge/adapters/rss.util.ts`：扫描器替换正则；`RssItem`、`stripHtml`、`inferNewsSeverity` 不变。
- adapter 无需改动：五个 RSS/JSON adapter 都走 `fetchText` / `fetchJson`。
- 新增测试 `security-evaluation-knowledge-fetch.test.ts`：响应体上限（含"提前停止读取 + cancel"断言）、JSON 同限、CDATA 与属性保真、未闭合 item 截断、400 KB 未闭合 flood 的线性时间（旧实现下该用例 13.9 s 超时，新实现 26 ms）。
- 宿主只同步模块源码：无迁移、无端口/事件/字段契约变更。