<div align="center">

<h1>NoesisFlow</h1>

<p>
  <em>Noesis（νοήσις · 纯粹思辨与理解）× Flow（沉浸阅读心流）</em>
</p>

<p>
  <strong>面向 AI 时代深度阅读与学术研究的新一代开源 ePub / PDF 阅读器 · 内置 3.5 KB 手写 WASM SIMD128 二进制引擎 · 真水墨屏与扫描件增强 · StarDict 离线辞典 · Obsidian/Anki 导出与本地混合 RAG 精读工作台</strong>
</p>

<p>
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md"><strong>简体中文</strong></a>
</p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/WASM%20SIMD128-3.5%20KB%20%E9%9B%B6%E4%BE%9D%E8%B5%96-654FF0?logo=webassembly&logoColor=white" alt="WASM SIMD128 3.5 KB" />
  <img src="https://img.shields.io/badge/Next.js-TypeScript-000000?logo=next.js&logoColor=white" alt="Next.js & TypeScript" />
  <img src="https://img.shields.io/badge/Node.js-%3E%3D18%20(22%20LTS)-339933?logo=node.js&logoColor=white" alt="Node.js >=18" />
  <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Docker-informational" alt="全平台支持" />
  <img src="https://img.shields.io/badge/%E9%9A%90%E7%A7%81-100%25%20%E6%9C%AC%E5%9C%B0%E4%BC%98%E5%85%88-2ea44f" alt="100% 本地优先" />
</p>

<p>
  <a href="#-30-%E7%A7%92%E4%B8%80%E9%94%AE%E5%90%AF%E5%8A%A8">一键启动</a> ·
  <a href="#-%E6%A0%B8%E5%BF%83%E7%89%B9%E6%80%A7">核心特性</a> ·
  <a href="#-wasm-simd128-%E5%AE%9E%E6%B5%8B%E6%80%A7%E8%83%BD%E5%9F%BA%E5%87%86">实测性能</a> ·
  <a href="#-%E7%B3%BB%E7%BB%9F%E6%9E%B6%E6%9E%84">系统架构</a> ·
  <a href="#-%E9%9A%90%E7%A7%81%E4%B8%8E%E9%85%8D%E7%BD%AE%E9%9A%94%E7%A6%BB">隐私与配置</a> ·
  <a href="#-%E5%BF%AB%E6%8D%B7%E9%94%AE%E9%80%9F%E6%9F%A5">快捷键</a>
</p>

<br />

<img src="docs/screenshots/hero-library.png" alt="NoesisFlow 旗舰书库与双语学术辞典" width="94%" />

</div>

<details open>
<summary><strong>📸 更多实机截图 — 真水墨屏模式 · 暗色学术 AI 工作台 · 全局命令面板 (Ctrl+K)</strong></summary>
<br />

|                           真 Carta 水墨屏模式 + 本地混合 RAG 知识库                           |                       暗色精读模式 + 6 套学术精读预设（Reading Lens）                       |
| :-------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------: |
| <img src="docs/screenshots/reading-eink.png" alt="NoesisFlow Carta 水墨屏模式与本地知识库" /> | <img src="docs/screenshots/dark-workbench.png" alt="NoesisFlow 暗色模式与学术 AI 工作台" /> |

<p align="center">
  <img src="docs/screenshots/command-palette.png" alt="NoesisFlow 全局 Ctrl+K 命令面板" width="84%" />
  <br />
  <sub><strong>全局命令面板（<code>Ctrl+K</code>）</strong> — 秒切书库、中英法德 2,972 条学术辞典瞬查与工作台快捷指令</sub>
</p>

</details>

---

## 为什么选择 NoesisFlow？

市面上大多数网页阅读器对 PDF 支持敷衍、检索数千条专业词条和知识库时卡顿明显，或者把 AI 伴读与云端订阅强绑定。**NoesisFlow** 源于开源阅读器 Flow，并面向 AI 时代完成了全栈重构——**完全开源、本地优先、直达 WebAssembly SIMD128 指令级加速**：

- **零后端、零遥测**：你的电子书、划线批注、本地知识库与 AI API 密钥 **100% 保留在本地**，不上传任何第三方服务器。
- **真正跑在二进制上的计算引擎**：向量混合检索 Top-K、Okapi BM25 评分、百万字级 UTF-8 全文搜索、PDF 智能白边检测、扫描版 PDF 像素 LUT 字迹加深与去灰底、FNV-1a 指纹全部运行在仅 **3,596 字节的手写 WASM SIMD128 汇编二进制**（`flow-engine-simd.wasm`，11 个内核，自动兼容无 SIMD 标量版与 JS 回退）。
- **开箱即用一键启动**：Windows 双击 `start.bat`，macOS / Linux / WSL 运行 `./start.sh`，自动完成 Node 检测、`pnpm` 引导、依赖安装、服务就绪探测与浏览器拉起。

---

## ✨ 核心特性

### 📖 旗舰级 ePub + 学术级 PDF 统一阅读架构

- **现代工作台布局与 URL 双向路由**：44px 极简顶部工作栏、多标签并行阅读、URL 实时同步 `/read/<id>?page=<N>`（刷新稳留当前书页且支持浏览器前进/后退）、非破坏性 **一键返回书库主页**（`Alt+H`）、**禅意专注模式**（`Alt+Z`）与全局 **命令面板**（`Ctrl+K`）。
- **对标 KOReader / Sioyek / Zotero 的 PDF 精读体验**：
  - 同时支持**左右翻页**与**上下连续滚动**，单页 / 双页对开、丝滑滚轮/手势缩放与适宽/适页切换，并支持 **按书独立持久化记忆 PDF 排版参数**（缩放、翻页模式、旋转、裁边与扫描增强参数互不串台）。
  - **WASM 智能去白边 & 扫描件增强（字迹加深 + 去灰底/水印）**：`< 1 ms` 识别墨迹边界自动裁边；内置 256 级 WASM RGBA LUT 内核（`rgba_apply_lut_inplace`，~9ms/页）实时增强影印古籍与发灰扫描 PDF。
  - **页面缩略图总览（Visual Page Browser，快捷键 `G`）**：懒加载缩略图网格视图，支持页码/区间筛选、批注徽章过滤与一键跳转（保留 `Alt+←` 回跳历史）。
  - **丝滑防跳选划词、彩色批注与区域截图**：内置 PDF.js v6 Chromium/Safari 选区锚点稳定器（彻底消除鼠标一抖跳选页底）、持久化高亮批注、框选截图、抓手拖拽（按 `Esc` 秒切回选字）与阅读位置一键回跳。
  - **内置离线 CJK 字库与 WASM 解码器**：自带 `pdfjs-cmaps` 与 `pdfjs-wasm`，中文古籍/扫描版学术 PDF 离线也能清晰渲染。

### 📰 真 Carta 质感水墨屏模式（E-Ink）与全套主题

- **零闪屏水墨屏模式**：柔和暖白纸面（`#f2efe9`）+ 锐利墨色文字（`#1c1b19`），贯穿全局 UI、ePub 与 PDF，顶部栏与命令面板一键切换。
- **日间 / 夜间 / 跟随系统瞬切**：PDF 夜间护眼走零主线程阻塞的 GPU 滤镜管线，配合自定义字体、行高、字重与护眼配色方案。

### ⚡ 3.5 KB 手写 WebAssembly SIMD128 计算引擎（11 个内核）

由 [apps/reader/scripts/build-wasm.mjs](apps/reader/scripts/build-wasm.mjs) 直接编码生成，**无需安装 Rust / C++ 工具链**，运行时维护 **3 块隔离的 WASM 线性内存池**：

1. **向量矩阵池**：常驻扁平 `Float32` 向量矩阵，执行 `f32x4` SIMD128 归一化、批量点积与融合混合检索 `hybrid_topk_f32`。
2. **高速暂存算力池**：执行无分支 `f32x4` Okapi BM25 批量评分 `bm25_score_batch_f32`、PDF 墨迹包围盒检测、`rgba_apply_lut_inplace` 扫描件去灰加深、像素滤镜与 `fnv1a_hash_u32`。
3. **常驻 UTF-8 文本池**：采用类 `ripgrep` 首尾双字节 `utf8_find_simd` / `batch_search_utf8_simd`，**每周期并行扫描 16 字节（~6 GB/s）**，检索全程零 JS 字符串 GC 抖动。

### 📚 零解析 `.fdict` 学术词典 + 自定义 StarDict 离线辞典导入

预置 **2,972 条专业中英法德双语词条** 与 **1,128 条交叉互参**，打包为自研 16 字节对齐 `.fdict` v2 二进制格式，支持单条按需惰性 UTF-8 解码与毫秒级 WASM SIMD128 全文检索：

- **《拉康精神分析介绍性辞典》**（迪伦·埃文斯，185 条核心词条，中/英/法/德对照）
- **《西方哲学英汉对照辞典》**（布宁 & 余纪元，2,787 条哲学词条，中英双语释义）
- **自定义离线辞典导入（StarDict / JSON / CSV / TSV）**：支持直接导入标准 **StarDict**（`.ifo` + `.idx` + `.dict` / `.dict.dz` 浏览器原生 gzip 解压）、**JSON** 或 **CSV/TSV** 个人术语库至 IndexedDB，自动接入 **WASM SIMD128 文本检索池**，毫秒级全文检索并自动辅助 AI 翻译与解读。
- **上下文学科自动消歧（`< 0.5 ms`）**：融合当前 System Prompt 预设、书名元数据与周边页面特征术语密度，自动判断当前文献属于「精神分析」还是「西方哲学」，离线查词与 AI 翻译均自动优先匹配对应学科释义，同时保留跨学科词条一键对比。

### 🗂 Obsidian 笔记、Anki 闪卡一键导出 & 个人术语本

- **一键导出 Obsidian Markdown（`.md`）**：自动生成规范 YAML Frontmatter、`[[双链]]` 术语列表、按章节分组的高亮引用块、颜色标签与个人批注，零改造直接落库 Obsidian / Logseq。
- **一键导出 Anki 闪卡（`.tsv`）**：生成 Anki 2.1.54+ 原生直导 TSV 牌组（`#separator:tab`、`#html:true`、`#tags column:3`），读书划线批注与个人术语本均可一键制卡复习。
- **内置个人术语本（Vocab Notebook）**：在划词词典弹窗或侧栏辞典一键收藏术语与原文语境摘录，持久化至 IndexedDB 并支持随时检索与批量导出。

### 🧠 本地优先混合 RAG 知识库（无 Embedding API 也能用）

- **零配置 IndexedDB 开箱即用 + 可选本地 SQLite 目录同步**：Chrome / Edge / Firefox / Safari 全浏览器兼容，随时切换本地 `knowledge.db` 持久化。
- **结构感知多格式导入**：支持 **PDF、ePub、Markdown、TXT、粘贴笔记** 以及 **从当前书库一键导入**。
- **纯离线 BM25 + 一键原地升级向量**：没有配置 Embedding API 时即可立即使用本地 **Okapi BM25** 关键词检索；配置向量模型后支持一键原地补建向量索引，升级为 **向量 + BM25 混合 WASM SIMD128 检索**。
- **实时检索沙盒与分片管理**：内置实时召回测试面板、标签分组筛选、单条分片展开/编辑/删除及 `AbortSignal` 随时中止索引。

### 🤖 学术 AI 伴读工作台与多模型路由

- **内置 6 套专业 System Prompt 预设**：拉康精神分析、弗洛伊德元心理学与临床、欧陆哲学精读、高难度原典细读（Exegesis）、苏格拉底-黑格尔辩证对话与通用模式，支持一键套用配套翻译/总结提示词或自定义。
- **对话模型与向量模型独立配置**：内置 **OpenAI**、**阿里百炼（DashScope）**、**DeepSeek**、**Ollama 本地模型** 预设模板（也可接入任意 OpenAI 兼容接口），支持一键连通性测试。
- **可固定、可拖拽、多标签并行流式 AI 弹窗**：划词「翻译 / 解释 / 词典」采用独立流式缓存槽——点击翻译后切去查词典或看解释，译文在后台持续流式生成且切回不重置；支持顶栏拖拽移动与图钉固定，配合整页并发翻译、页面结构化总结、全书对话（Book Chat）与检索质量评测面板。

---

## 📊 WASM SIMD128 实测性能基准

以下数据基于仓库内真实二进制产物（`flow-engine-simd.wasm` + 两本 `.fdict` v2 词典）在 Node.js / V8 环境下与纯 JavaScript 实现的同口径实测对比：

| 计算任务                                                |     纯 JS 基准 | NoesisFlow 二进制 / WASM SIMD128 |                           实测提速 |
| ------------------------------------------------------- | -------------: | -------------------------------: | ---------------------------------: |
| 双词典全文检索 `"结扣点"`（2,972 条 / ~6 MB UTF-8）     |       24.31 ms |                      **1.30 ms** |                            **19×** |
| 双词典全文检索 `"phenomenology"`（2,972 条）            |       18.14 ms |                      **0.96 ms** |                            **19×** |
| 双词典全文检索 `"dasein"` / `"康德"`                    | 9.84 / 9.71 ms |               **0.68 / 0.72 ms** |                        **13×–15×** |
| RAG Okapi BM25 批量评分（1 万切片 × 50 词，`f32x4`）    |       11.05 ms |                      **0.58 ms** |                          **19.2×** |
| RAG 融合向量余弦 + 关键词混合 Top-K                     |       21.40 ms |                      **4.26 ms** |                           **5.0×** |
| `.fdict` v2 二进制词典加载 vs JSON 解析（0 正文堆分配） |       12.86 ms |                      **5.87 ms** | **2.2×**（解析体积减少 6.4×–8.6×） |
| 纯 UTF-8 SIMD128 子串扫描吞吐（4.2 MB 语料）            |              — |          **0.70 ms (~6.0 GB/s)** |                 **每周期 16 字节** |

> 无需任何外部编译器，随时运行 `pnpm --filter @flow/reader build:wasm` 即可重编并复现基准测试。

---

## 🏗 系统架构

```mermaid
flowchart LR
  UI["Next.js + React 旗舰工作台<br/>(书库主页 · ePub · PDF · 水墨屏 · Ctrl+K)"]
  WASM["flow-engine-simd.wasm (3.5 KB)<br/>3 块隔离 WASM 线性内存池"]
  A1["内存池 1：向量矩阵<br/>f32x4 余弦 + 融合混合 Top-K"]
  A2["内存池 2：高速暂存<br/>f32x4 BM25 · 智能裁边 · FNV-1a"]
  A3["内存池 3：UTF-8 文本语料<br/>每周期 16 字节 SIMD 全文搜索"]
  FDICT[".fdict v2 二进制词典<br/>按需惰性 UTF-8 解码 · 2,972 条"]
  KB["本地混合知识库<br/>IndexedDB + 可选 SQLite WASM"]
  AI["浏览器直连 AI 接口<br/>OpenAI · DeepSeek · 阿里百炼 · Ollama"]

  UI --> WASM
  WASM --> A1
  WASM --> A2
  WASM --> A3
  FDICT -->|"原始字节直拷"| A3
  KB -->|"向量矩阵与词频"| A1
  KB -->|"Okapi BM25"| A2
  UI -->|"浏览器直连 HTTPS<br/>(密钥仅存本地)"| AI
```

---

## 🚀 30 秒一键启动

### 环境要求

- **[Node.js](https://nodejs.org/) 18+**（推荐 **Node.js 22 LTS**）
- `pnpm` 将由一键脚本通过 Corepack / npm **自动安装与激活**，无需手动折腾。

### 方式一：一键安装依赖 + 启动脚本（推荐）

**Windows**：直接双击根目录 `start.bat`，或在终端执行：

```bat
start.bat
```

**macOS / Linux / WSL**：

```bash
./start.sh
```

_（若通过 GitHub 下载 `.zip` 解压导致缺少执行权限，先执行 `chmod +x start.sh && ./start.sh`。）_

> **追求极致运行速度？** 为任意脚本传入 `--prod` 参数（`start.bat --prod` 或 `./start.sh --prod`），将自动使用 Rust SWC 编译生产优化包并在 `http://localhost:7127` 启动。

脚本会自动完成全部流程：

- 自动校验 Node.js 版本（`>= 18`）
- 优先通过内置 Corepack 自动引导 `pnpm`（避免 macOS/Linux 全局安装 `sudo` 权限报错）
- 若不存在 `apps/reader/.env.local`，自动从模板复制一份（绝不覆盖你已有的私人配置）
- 自动执行 `pnpm install` 安装全部工作区依赖
- 仅启动 `@flow/reader`（端口 **7127**），并在探测到服务真正就绪后自动打开浏览器，告别“无法访问”白屏

### 方式二：命令行手动启动

```bash
git clone https://github.com/Ivoripuion/NoesisFlow.git
cd NoesisFlow
pnpm install
pnpm dev:reader
# 浏览器访问 http://localhost:7127
```

### 方式三：Docker Compose 一键部署

```bash
docker compose up --build
# 浏览器访问 http://localhost:7127
```

_（无需提前手写 `.env.local` 即可直接构建并运行。）_

---

## 🔐 隐私与配置隔离

本项目严格区分**可公开发布的通用预置资产**与**绝不外泄的个人敏感凭据**：

| 配置 / 数据类别                       | 存放位置                                                   | 是否发布到 GitHub | 说明                                                         |
| ------------------------------------- | ---------------------------------------------------------- | :---------------: | ------------------------------------------------------------ |
| **学术 System Prompt 预设与模型模板** | `apps/reader/src/promptPresets.ts`、`AIView.tsx`           |     ✅ 已预置     | 仅含学术方法论提示词与公开 API 地址，**不含任何密钥**        |
| **预编译 WASM 与 `.fdict` 学术词典**  | `apps/reader/public/*.wasm`、`public/dictionaries/*.fdict` |     ✅ 已预置     | 开箱即用的离线专业词典与 3.5 KB SIMD 计算引擎                |
| **环境变量示例模板**                  | `apps/reader/.env.local.example`                           |     ✅ 已预置     | 仅保留空占位符与注释说明（Dropbox 同步 / Sentry 均默认关闭） |
| **个人 AI API Key 与供应商卡片**      | 浏览器 `localStorage`                                      |    ❌ 绝不发布    | 在界面「AI 设置」中配置，仅从浏览器直连你指定的接口          |
| **个人书库、批注与本地知识库**        | 浏览器 `IndexedDB` / 本地 `rags/*.db`                      |    ❌ 绝不发布    | 已被 `.gitignore` 与 `.dockerignore` 严格排除                |
| **个人环境变量凭据**                  | `apps/reader/.env.local`                                   |    ❌ 绝不发布    | 已被 `.gitignore` 严格排除（仅放行 `*.example`）             |

### 发布前自动化安全体检

每次提交代码或发布前，可执行内置的自动化安全与兼容性检查：

```bash
pnpm check:release
```

该脚本会扫描所有待发布文件，强制拦截任何 `.env.local`、`.db`、真实 API Key、Token、Sentry DSN、本机绝对路径及 `start.sh` 的 CRLF 换行问题，并核验全部 `.wasm` / `.fdict` 预置资产完整性。

---

## ⌨️ 快捷键速查

| 快捷键                    | 功能                                                            |
| ------------------------- | --------------------------------------------------------------- |
| `Ctrl + K` / `Cmd + K`    | 打开全局命令面板（切书、切换主题/水墨屏、快速查词、工作台操作） |
| `Alt + H`                 | 一键在「书库主页」与「当前阅读会话」之间无损切换                |
| `Alt + Z`                 | 开启 / 退出禅意专注模式（按 `Esc` 快速退出）                    |
| `←` / `→`                 | 上一页 / 下一页（ePub 与分页模式 PDF）                          |
| `Ctrl + 滚轮` / `+` / `-` | PDF 平滑放大 / 缩小                                             |
| `Ctrl + F`                | PDF / 书内全文检索                                              |
| `G`                       | 打开 / 关闭 PDF 页面缩略图总览（Visual Page Browser）           |

---

## 🛠 常用开发与构建命令

```bash
pnpm dev:reader                         # 启动阅读器开发模式 (http://localhost:7127)
pnpm build:reader                       # 构建 SWC 压缩的生产优化包
pnpm start:reader                       # 启动生产服务 (端口 7127)
pnpm lint:reader                        # 运行 ESLint 与 Next.js 代码检查
pnpm check:release                      # 执行发布前安全防泄漏与跨平台兼容性检查
pnpm --filter @flow/reader build:wasm   # 重新编排生成 WASM SIMD128 与标量二进制
pnpm --filter @flow/reader build:fdict  # 重新打包 .fdict 二进制词典
```

### 仓库目录结构

```text
NoesisFlow/
├── apps/
│   ├── reader/           # 核心阅读器应用 (Next.js + ePub + PDF + WASM + RAG，端口 7127)
│   │   ├── public/       # 预编译 .wasm 引擎、.fdict 二进制词典、PDF CJK 字符集
│   │   ├── scripts/      # 零外部依赖 WASM 汇编生成器与 .fdict 打包脚本
│   │   └── src/          # 界面组件、BookChat、混合 RAG、WASM 绑定、提示词预设
│   └── website/          # 项目官网 (端口 7117)
├── packages/
│   ├── epubjs/           # 增强版内置 ePub.js 阅读引擎
│   ├── internal/         # 跨包共享工具库
│   └── tailwind/         # Material 风格 Tailwind 主题预设
├── scripts/
│   └── check-release.mjs # 发布前凭据防泄漏与跨平台兼容性守卫
├── start.bat / start.sh  # Windows / macOS / Linux / WSL 一键安装与启动脚本
└── Dockerfile / docker-compose.yml
```

---

## 🙏 致谢与开源协议

- **NoesisFlow** 源于开源项目 [pacexy/flow](https://github.com/pacexy/flow)，并面向 AI 时代进行了全方位演进：新增学术级 PDF 阅读与防跳选套件、真水墨屏模式、手写 3.5 KB WebAssembly SIMD128 二进制引擎、`.fdict` 零解析二进制学术词典与上下文学科消歧、现代书库与命令面板架构以及离线可用混合 RAG 与 AI 伴读工作台。
- 感谢 [Next.js](https://nextjs.org/)、[PDF.js](https://mozilla.github.io/pdf.js/)、[epub.js](https://github.com/futurepress/epub.js/)、[sql.js](https://sql.js.org/) 与 [Dexie.js](https://dexie.org/) 等优秀开源基石。
- 本项目采用 **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** 协议开源。

<div align="center">
  <br />
  <strong>如果 NoesisFlow 提升了你的阅读与学术研究效率，欢迎点亮一颗 ⭐ Star 支持！</strong>
</div>
