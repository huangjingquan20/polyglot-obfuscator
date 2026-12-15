# Polyglot Obfuscator

多语言代码混淆、运行时保护壳与工程构建平台，同时支持 **JavaScript / Python / Shell**，提供 Web 工作台、RESTful API 与本地 CLI 工具链。

> 仓库地址：[https://github.com/huangjingquan20/polyglot-obfuscator](https://github.com/huangjingquan20/polyglot-obfuscator)

## 核心特性

- **三套多语言混淆引擎**
  - **JavaScript**：基于 `javascript-obfuscator` 的三档强度预设（`light` / `standard` / `max`），支持 `.js` / `.mjs` / `.cjs` 模块与 API 高级选项覆盖。
  - **Python**：提供 `light`（无源码改写的单层自解压壳）与 `high`（自研词法分析与变量重命名、字符串/字节编码加密、整数变换与双层自解压壳），兼容 shebang、PEP 263 编码声明、`__future__`、docstring（含拼接与括号多行）、PEP 695 `type` 类型别名、PEP 750 模板字符串（`t""` / `rt""` / `tr""`）、Unicode 代理字符与动态反射场景。
  - **Shell**：提供 `base64` 与 `high`（多层编码、字符替换与八进制转义拼接）两档保护，严格保留 `$@` / `$#` / `$0` / `BASH_SOURCE` 参数、标准输入与非零退出码。
- **可选运行时保护壳（Armor）**
  - 支持 `pack`（SHA-256 计数器密钥流加密 + 完整性校验）、`antidebug`（运行时反调试检测与后台轮询）、JavaScript 专用私有栈式字节码虚拟机（`vm`）及 Python 专用 CPython 字节码加密壳（`bytecode`）。
- **线程隔离与高可用调度**
  - 所有混淆与加壳任务统一运行在独立的 `worker_threads` 池中（默认上限 4 个工作线程、最多 32 个排队任务、单次排队与执行各限时 30 秒、单线程 V8 老生代堆上限 256 MiB），不阻塞 HTTP 主事件循环。
- **即开即用的 Web 工作台与开放 API**
  - Monaco 双栏编辑器、上传文件扩展名自动锁定与原名保留下载（`*.obfuscated.<ext>`）、URL 参数状态同步、SQLite 用量审计、`po_` 前缀 API Key 签发与配额管理。
- **工程化 CLI 与发布签名**
  - 提供单命令批量文件混淆（`npm run batch`）以及多文件工程构建、可选 Python 原生扩展编译（Cython）、输入输出等价对比与 Ed25519 离线清单签名（`npm run project`）。

---

## 快速开始

### 1. 环境要求

- **必需**：Node.js >= 20
- **可选（用于部分引擎测试、Python 字节码壳及工程原生编译）**：
  - Python >= 3.10（推荐 3.12+ / 3.14）
  - Bash（Windows 可直接使用 Git Bash）
  - C/C++ 编译工具链（Linux `gcc` / macOS Xcode CLT / Windows Visual Studio C++ Build Tools）与 `requirements-build.txt` 中的 `cython`、`setuptools`
  - Chrome 或 Edge（用于浏览器端 UI 自动化测试）

### 2. 本地安装与运行

```bash
git clone https://github.com/huangjingquan20/polyglot-obfuscator.git
cd polyglot-obfuscator
npm install
cp .env.example .env   # Windows PowerShell 可使用 Copy-Item .env.example .env
npm run dev            # 或 npm start
```

服务启动后会在控制台输出启动信息，默认监听 `http://localhost:3000`：

- `/`：在线多语言代码混淆工作台（左栏配置语言/等级/保护壳与统计指标，右栏双栏编辑器）
- `/docs`：交互式 RESTful API 文档与 API Key 管理页

### 3. Docker 部署

仓库内置基于 `node:24-alpine` 的多阶段 `Dockerfile`（运行阶段包含 Node.js 24 与 Python 3 运行时，并以非 root 用户 `node` 运行）：

```bash
# 拉取预构建镜像（GitHub Actions 自动发布 linux/amd64 与 linux/arm64）
docker run -d --name polyglot-obfuscator \
  -p 3000:3000 \
  -v polyglot-data:/app/data \
  ghcr.io/huangjingquan20/polyglot-obfuscator:latest

# 或从本地源码构建并验证
docker build -t polyglot-obfuscator .
node scripts/docker-smoke.js polyglot-obfuscator
docker run -d --name polyglot-obfuscator \
  -p 3000:3000 \
  -v polyglot-data:/app/data \
  polyglot-obfuscator
```

SQLite 数据库默认保存在容器 `/app/data/polyglot.db`，通过卷挂载持久化。如部署环境需显式关闭 Python 字节码保护壳能力，可传入环境变量 `PO_NO_PYTHON_RUNTIME=1`。

---

## 语言等级与保护能力

### JavaScript（默认 `standard`）

| 能力项 | `light` | `standard`（默认） | `max` |
| --- | :-: | :-: | :-: |
| 压缩与十六进制标识符 | ✅ | ✅ | ✅ |
| 字符串数组 + 编码 | — | ✅（base64） | ✅（rc4） |
| 控制流扁平化 | — | ✅（0.5） | ✅（1.0） |
| 死代码注入与字符串拆分 | — | — | ✅ |
| 数字转表达式与调试保护 | — | — | ✅ |
| 自我保护（`selfDefending`） | — | ✅ | ✅ |

接口支持通过 `options` 字段覆盖 `selfDefending`、`debugProtection`、`controlFlowFlattening`、`deadCodeInjection`、`stringArray` 与 `identifierNamesGenerator`。

### Python（默认 `high`）

| 等级 | 处理方式 | 适用场景 |
| --- | --- | --- |
| `light` | 原源码不改写，包一层 `zlib + base64` 自解压执行外壳 | 追求极高跨版本、极限语法兼容性 |
| `high`（默认） | 词法重命名、字符串/字节 UTF-8 安全加密、整数表达式拆分 + 双层自解压外壳 | 隐藏源码字面量、变量结构与注释 |

> 向后兼容：传入 `standard` 或 `max` 会自动映射到 `high`。

### Shell（默认 `base64`）

| 等级 | 处理方式 |
| --- | --- |
| `base64`（默认） | `eval "$(echo "<base64>" \| base64 -d)"`，保留 shebang、位置参数（`"$@"` / `$#` / `$1`）与标准输入 |
| `high` | 在子 Shell 中组合 base64、`tr` 字符映射与八进制 `printf` 拆分变量还原执行，不污染宿主环境与标准输入 |

> 向后兼容：传入 `light` / `standard` 映射到 `base64`，`max` 映射到 `high`。

---

## 运行时保护壳（Armor）

除常规混淆外，`javascript` 与 `python` 均支持叠加 `armor` 运行时保护壳（`shell` 不支持并会返回 `UNSUPPORTED_ARMOR`）。两种语言的强保护模式严格区分命名，不混用：

### JavaScript 可选模式

- `none`：仅使用常规混淆。
- `pack`：整体用 SHA-256 计数器密钥流异或加密，附带完整性校验标签，运行时动态解密执行。
- `antidebug`：`pack` + 运行时反调试检测（`debugger` 计时陷阱、`Function.prototype.toString` / `Date.now` 钩子校验、Node inspector 状态检测及定时复检）。
- `vm`：使用 `acorn` 解析并将受支持子集编译为随机化操作码的私有栈式字节码与加密常量池，由内嵌迷你 VM 解释执行。遇到超出子集范围的语法（如 `class`、`async/await`、生成器、`try/catch`、`import/export`、解构、可选链等）时**自动降级为 `pack + antidebug`** 并在 `notice` 中提示。
- `vm+antidebug`：字节码 VM 叠加周期性运行中反调试校验。
- `full`：组合 `pack` + `antidebug` + `vm`。

### Python 可选模式

- `none` / `pack` / `antidebug`：其中 Python 反调试会检查 `sys.gettrace` / `sys.getprofile` 及 CPython 原始函数篡改、`PYTHONINSPECT` / `PYTHONBREAKPOINT`、`sys.modules` 常见调试器模块、`sys.monitoring`（3.12+）、Windows `IsDebuggerPresent` 以及 Linux `/proc/self/status` `TracerPid`（含后台守护线程轮询）。
- `bytecode`：在构建环境通过 Python 编译为 `marshal` 字节码并加密；壳内同时保留加密源码备份——当运行环境与构建环境的 CPython 主次版本一致时直接执行字节码，跨版本运行时自动回退至加密源码现场编译执行。
- `bytecode+antidebug`：`bytecode` + `antidebug`。
- `full`：组合 `pack` + `antidebug` + `bytecode`。

也支持以对象形式指定，例如 `{"pack": true, "antiDebug": true, "vm": true}`（JS）或 `{"bytecode": true}`（Python），并可通过 `key`（64 位十六进制字符串）固定壳密钥。跨语言错配（如对 Python 传 `vm`）会直接返回 HTTP 400 `INVALID_ARMOR`。

### 威胁模型声明

客户端混淆与保护壳的目标是显著提高静态阅读与初级动态分析成本，而非密码学意义上的绝对不可破解：解密密钥和虚拟机/加载器逻辑仍需随产物分发，无法阻止受控运行环境中的内存转储、核心解释器插桩或动态追踪。业务核心密钥与敏感鉴权逻辑应始终留在服务端。

---

## RESTful API

| 方法 | 路径 | 说明 | 鉴权 |
| --- | --- | --- | --- |
| `POST` | `/api/v1/obfuscate` | 提交代码进行混淆及可选加壳（解码后原文上限 `MAX_CODE_BYTES`，默认 200KB） | 可选 `X-API-Key` |
| `POST` | `/api/v1/keys` | 凭邮箱获取 API Key（同邮箱幂等，签发限流 5 次/分钟/IP） | — |
| `GET` | `/api/v1/keys/me` | 查询当前 API Key 的今日及累计用量与剩余配额 | 需要 `X-API-Key` |
| `GET` | `/api/v1/languages` | 获取支持语言、等级预设、保护壳选项与体积上限 | — |
| `GET` | `/api/v1/health` | 返回服务状态、运行时间、版本与体积限制 | — |

限流策略：匿名请求默认每分钟 10 次/IP；持有 `po_` 前缀 API Key 的请求默认每分钟 100 次、每日 5,000 次（UTC 00:00 重置），超限返回 `429` 与 `Retry-After` 响应头。所有接口错误均返回结构化 JSON（含 `requestId` 与机器可读 `error.code`）。

```bash
curl -X POST http://localhost:3000/api/v1/obfuscate \
  -H "Content-Type: application/json" \
  -H "X-API-Key: YOUR_API_KEY" \
  -d '{
    "language": "python",
    "level": "high",
    "armor": "bytecode+antidebug",
    "code": "def greet(name):\n    print(f\"hello {name}\")\ngreet(\"world\")\n"
  }'
```

---

## CLI 批量处理与工程构建

### 批量混淆文件

```bash
npm run batch -- dist app.js helper.mjs lib.cjs worker.py deploy.sh
```

- 第 1 个参数为输出目录，后续为 UTF-8 源文件路径，按原文件名写出且不覆盖已有文件。
- 可通过环境变量 `PO_ARMOR=full` 等为支持的 JS/Python 文件统一叠加保护壳。

### 多文件工程构建与签名发布

```bash
# 为工程目录准备 Python 构建环境（可选，原生扩展编译需要 Cython + setuptools + C 编译器）
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-build.txt   # Linux/macOS 使用 .venv/bin/python

# 1. 构建工程产物（将 pkg/calc.py 编译为原生 .pyd/.so，其余 .py/.js 经检查后轻量保护并保留目录与资源）
npm run project -- build app release pkg/calc.py

# 2. 对比原工程与构建产物在入口脚本上的标准输出/错误输出与退出码一致性（超时 30s）
npm run project -- compare app release main.py main.js

# 3. 生成 Ed25519 密钥对、签名发布目录并验签
npm run project -- keygen ../release-keys
npm run project -- sign release ../release-keys/private.pem release.sig
npm run project -- verify release ../release-keys/public.pem release.sig
```

- 构建目录可叠加 `PO_ARMOR=pack|antidebug|vm|bytecode|full`，可通过 `PO_PYTHON` 指定自定义 Python 解释器路径。
- `sign` / `verify` 使用 `PolyglotObfuscator-v1` 清单格式对排序后的所有文件相对路径与 SHA-256 摘要生成 Ed25519 签名（请勿将私钥放入待发布目录或源码仓库）。

---

## 环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 监听端口 |
| `HOST` | `0.0.0.0` | HTTP 监听地址 |
| `DB_PATH` | `data/polyglot.db` | SQLite 数据库路径 |
| `ANON_RATE_LIMIT` | `10` | 匿名请求每分钟上限（按 IP） |
| `KEY_RATE_LIMIT` | `100` | API Key 每分钟上限 |
| `KEY_DAILY_QUOTA` | `5000` | API Key 每日配额上限 |
| `KEY_ISSUE_RATE_LIMIT` | `5` | 签发 Key 每分钟上限（按 IP） |
| `MAX_CODE_BYTES` | `204800` | 单次代码原文最大字节数（200KB） |
| `LOG_LEVEL` | `info` | `pino` 日志级别（`trace` / `debug` / `info` / `warn` / `error`） |
| `NODE_ENV` | `development` | 设为 `production` 时关闭控制台美化并输出 JSON 日志 |
| `PO_NO_PYTHON_RUNTIME` | 未启用 | 设为 `1` 时禁用 Python `bytecode` / `full` 保护壳并从元数据中隐藏 |
| `PO_ARMOR` | `none` | CLI `batch` / `project build` 默认叠加的保护壳模式 |
| `PO_PYTHON` | 自动探测 | 指定工程构建及字节码壳使用的 Python 解释器路径 |
| `PO_BROWSER` | 自动探测 | 指定 UI 自动化测试使用的 Chrome/Edge 可执行文件路径 |

---

## 目录结构

```text
polyglot-obfuscator/
├── Dockerfile
├── LICENSE
├── README.md
├── package.json
├── requirements-build.txt
├── .env.example
├── .github/workflows/docker.yml
├── public/                     # Web 静态页面、主题样式与 Monaco 前端脚本
│   ├── index.html              # 主工作台（双栏编辑器 + 参数侧栏）
│   ├── docs.html               # 开放 API 文档与 Key 申请页
│   ├── assets/logo.svg
│   ├── css/
│   └── js/
├── src/
│   ├── server.js               # Fastify 服务入口
│   ├── app.js                  # HTTP 中间件、CORS、静态资源与路由挂载
│   ├── config.js               # 环境变量与服务限制配置
│   ├── core/
│   │   ├── index.js            # 统一混淆入口（Worker 池调度 + 统计）
│   │   ├── javascript.js       # JavaScript 混淆器封装
│   │   ├── presets.js          # 各语言预设与 Armor 元数据
│   │   ├── shell.js            # Shell 编码引擎
│   │   ├── python/             # Python 自研词法分析器与转换引擎
│   │   ├── armor/              # 加壳、反调试、JS VM 与 Python 字节码壳
│   │   ├── worker-pool.js      # worker_threads 线程池
│   │   └── obfuscate-worker.js # Worker 线程任务执行器
│   ├── db/index.js             # SQLite（WAL）建表与查询封装
│   ├── middleware/             # API Key、限流与统一错误处理
│   ├── routes/                 # /api/v1 接口与前端页面路由
│   └── utils/                  # 启动横幅、日志与统计工具
└── scripts/
    ├── batch.js                # 批量混淆 CLI
    ├── project.js              # 多文件工程构建、对比与 Ed25519 签名 CLI
    ├── python_project.py       # Python AST/符号表检查与 Cython 扩展构建器
    ├── docker-smoke.js         # 容器端到端冒烟验证脚本
    ├── strict-reporter.js      # 严格测试报告器（禁止 skip/todo）
    ├── test-engines.mjs        # 三语言核心引擎行为与语法拒绝测试
    ├── api.test.js             # HTTP API、限流/体积与 SQLite 集成测试
    ├── armor.test.js           # JS/Python 保护壳与并发线程化测试
    ├── project.test.js         # 工程构建、原生扩展与签名验证测试
    ├── regression.test.js      # 长期兼容性回归测试与线程池状态测试
    └── ui.test.js              # 基于 Playwright + Chrome/Edge 的真实浏览器端测试
```

---

## 自动化测试

项目使用严格测试报告器（[strict-reporter.js](./scripts/strict-reporter.js)）：测试套件中若出现任何 `skip` 或 `todo` 均会直接视为失败。

```bash
# 运行完整测试套件（API + 回归 + 工程原生编译 + 浏览器 UI + 保护壳 + 三语言引擎）
npm test

# 仅运行通用测试（不含 armor.test.js）
npm run test:general

# 单独运行三语言引擎核心等价性与语法检测
node scripts/test-engines.mjs
```

---

## License

[MIT](./LICENSE) © 2026 huangjingquan20
