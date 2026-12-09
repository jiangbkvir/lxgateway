# lxgateway · LX 音源聚合网关

> 作者：jiangbkvir

一个独立的 LX Music 自定义源聚合服务。服务端定时拉取
[`guoyue2010/lxmusic-`](https://github.com/guoyue2010/lxmusic-) 的最新 release，解压并识别其中的音源脚本；客户端只需导入一次动态随机音源地址，之后的音源更新、排序和故障切换都在服务端完成。

> 当前仓库为私有仓库，待功能稳定后再评估是否开源。

## 特性

- **固定音源地址**：客户端只导入一次随机地址，服务端更新音源后客户端无需重新导入。
- **自动同步上游**：启动时与定时拉取上游最新 release，支持手动立即同步。
- **自动排序与故障切换**：按平台维护候选源，根据成功率、耗时和健康评分动态排序；失败自动冷却并切换下一个源。
- **播放可用性探测**：解析结果先做 Range 小样本探测，识别网页、空响应和伪装成音频的内容，减少“接口成功但无法播放”。
- **可选媒体代理**：由网关转发音频，处理 Referer、UA、Range 和防盗链限制。
- **自定义音源**：支持上传 LX 音源脚本，自定义源不会被自动同步任务删除。
- **完整管理后台**：登录、音源管理、运行配置、同步日志、解析处理记录与过期清理。
- **轻量部署**：Node.js + SQLite，Docker Compose 一键启动。

## 快速开始

```bash
git clone https://github.com/jiangbkvir/lxgateway.git
cd lxgateway
cp .env.example .env
# 修改 ADMIN_PASSWORD
docker compose up -d --build
```

- 管理后台：`http://<主机IP>:9530/admin`
- 音源地址：登录后台「概览」页查看随机路由，形状为 `http://<主机IP>:9530/<随机字符串>`
- 健康检查：`http://<主机IP>:9530/healthz`

Docker Compose 会将容器的 `0.0.0.0:3000` 映射到宿主机 `9530`，因此可通过宿主机局域网 IP 访问。直接运行 `npm start` 时默认只监听 `127.0.0.1:3000`；需要局域网访问时设置 `HOST=0.0.0.0`，客户端使用后台显示的局域网随机地址。

在 LX Music 中使用“在线导入音源”，填入后台生成的随机地址。更换路由后旧地址立即失效，客户端需要重新导入新地址；服务端音源更新不会改变该地址。

## 自动构建镜像

仓库内置 GitHub Actions 工作流 `.github/workflows/docker-publish.yml`：

- Pull Request：安装依赖、运行测试、类型检查和后台构建。
- 推送到 `main`：构建 `linux/amd64` 与 `linux/arm64` 镜像并推送 GHCR。
- 推送 `v*.*.*` 标签：额外生成镜像版本标签。
- 手动触发：在 Actions 页面运行 `Docker CI`。

默认镜像地址：

```text
ghcr.io/jiangbkvir/lxgateway:latest
```

如需同时推送到 Docker Hub，请在仓库的 `Settings -> Secrets and variables -> Actions` 中添加：

| Secret | 说明 |
| --- | --- |
| `DOCKERHUB_USERNAME` | Docker Hub 用户名，建议使用全小写 |
| `DOCKERHUB_TOKEN` | Docker Hub Access Token，权限选择 `Read & Write` |

配置完成后，工作流会把 GHCR 中同一组标签复制到 `docker.io/<DOCKERHUB_USERNAME>/lxgateway`，不会重复构建镜像。未配置这两个 Secret 时自动跳过 Docker Hub，不影响 GHCR 发布。

拉取示例：

```bash
docker pull ghcr.io/jiangbkvir/lxgateway:latest
docker pull docker.io/<DOCKERHUB_USERNAME>/lxgateway:latest
```

私有仓库对应的 GHCR 镜像默认也是私有镜像，服务器首次拉取前需执行 `docker login ghcr.io`。Docker Hub 侧如果尚未创建仓库，请先创建 `lxgateway` 仓库或确认账号允许首次推送自动创建。

## 工作原理

1. 启动时和每隔「定时同步间隔」小时检查上游最新 release；可在后台关闭启动同步。
2. 下载 release 中的 zip，校验 SHA256，并兼容 UTF-8/GBK 文件名解压。
3. 从 `一般/`、`优质/` 等目录读取 `.js` 脚本，执行初始化并捕获 `inited` 事件，自动记录支持平台、actions、qualitys。
4. 客户端播放时，动态路由返回的混淆脚本把 `{ source, action, info }` 转发到同一动态路由下的解析接口。
5. 服务端按对应平台的动态健康评分自动排序；首个候选独享短暂窗口，失败后其余候选按延迟错峰并发救场，返回的地址会先做 Range 小样本探测，确认是音频（或有效播放列表）后才算成功；失败达到阈值后临时冷却，随后自动恢复；成功结果短时缓存。成功过的音源会在后续请求中自动靠前。
6. 默认开启媒体代理：解析接口返回网关的随机短链，由网关带 Range、Referer 和 UA 转发音频，避免上游地址绑定服务端 IP、防盗链或客户端无法直连；短链过期或上游返回网页时，网关会自动重新解析一次并继续播放；关闭后返回上游直链。

## 管理功能

- 单管理员登录，密码使用 `scrypt` 加盐保存，会话使用 HttpOnly Cookie，管理操作有 CSRF 校验。
- 音源列表：名称、版本、作者、类型（自动导入/自定义）、支持平台、音质、启用状态、健康状态。
- 自动导入与自定义音源统一管理，自定义音源不会被自动同步任务删除。
- 按平台启停、手动测试单个音源；排序完全自动，成功历史与耗时用于动态选择最快可用源。
- 上传自定义 LX 音源脚本，自动识别平台与音质；自定义音源不会被自动同步删除。
- 当前 release、上次同步时间、下次检查时间、立即同步、同步日志。
- 解析处理记录：请求 ID、平台、音质、歌曲摘要、候选尝试、最终成功源、耗时；支持平台/结果/关键词筛选、过期清理和清空。
- 支持在后台修改管理员密码。
- 自动下载的音源仅保存脚本文件与 MD5（不存完整内容到数据库）；自定义音源独立存放。

### 排序与最快返回

- 排序完全自动；音质匹配、成功率、平均耗时、最近成功时间和健康评分共同参与排序。
- 成功越稳定、历史耗时越短、最近成功时间越近的源优先级越高。
- 后台「音源管理」展示的排名与实际解析尝试顺序来自同一套计算；可切换排序音质查看对应排序。
- 「并发竞争候选数」大于 1 时启用救场并发；首个候选的独占窗口按它自己的历史平均耗时动态计算（约 2.5 倍，600ms–4s），失败后其余候选按排序错峰启动，第一个返回可播放 `http(s)` 地址的源胜出；设为 `1` 则严格串行。
- 「后续候选延迟」用于错峰发起救场请求，默认 350ms，避免一次失败同时唤醒所有上游。
- 「单次解析总预算」限制一次客户端请求最多等待多久，超过后不再启动新候选，避免极端情况下等待数分钟。
- 相同歌曲的并发解析请求会合并，减少重复上游调用。
- 播放地址校验会读取真实响应体开头（最小 Range 请求，约 2KB）后立即断开，不再只信 HEAD；拒绝 403/404、HTML/JSON 网页、空响应、伪装成二进制或空 `Content-Type` 的无效内容；缓存命中时也会再次轻量探测，超过 20 秒的缓存会绕过探测缓存强制复检，失效地址会删除缓存并自动切换下一个音源。
- 媒体代理在转发前会嗅探第一块响应体；即使上游把过期网页标成 `audio/mpeg` 并返回 HTTP 200，也会识别为网页、刷新播放地址后重试，避免“接口成功但客户端播不了”。

### 管理后台

- 管理地址固定为 `/admin/`，菜单导航包含「概览、音源管理、更新管理、处理记录、运行配置」。
- 自定义音源上传已合并到「音源管理」页面，通过类型筛选区分自动导入与自定义音源。
- 后台由 Nuxt 3 + Element Plus 实现，深色固定侧栏，移动端抽屉菜单。
- 登录使用 HttpOnly Cookie，后台管理接口支持 CSRF 校验；会话状态保存在 SQLite。

## 数据目录

```text
data/
├── lxgateway.db        # SQLite：管理员、音源、健康状态、会话、记录、同步日志
├── scripts/<release>/  # 按版本保存的脚本快照（当前版本由 release.tag 指定）
└── custom/             # 自定义上传的音源脚本
```

直接备份整个 `data/` 即可；升级前建议保留旧版备份。旧的 `state.json`、records 与 updates NDJSON 会在 SQLite 初始化时迁移成功后删除。

## 运行时配置

| 配置项 | 数据库默认值 | 后台可修改 | 说明 |
| --- | --- | --- | --- |
| `syncIntervalHours` | `6` | 是 | 定时同步间隔 |
| `syncOnStart` | `true` | 是 | 启动时立即同步 |
| `githubApiUrl` | `https://api.github.com/guoyue2010/lxmusic-` | 否（固定） | 上游仓库 API 地址，后台只读 |
| `downloadProxyTemplate` | 8 个常用代理 | 是 | release 下载代理；一行一个，支持 `{url}` 占位符，失败时按顺序轮询；后台可一键填入常用列表，单个代理 15 秒无响应即跳过 |
| `cacheTtlSeconds` | `120` | 是 | 播放地址缓存时间 |
| `verifyPlayback` | `true` | 是 | 返回前探测播放地址是否真的可播放 |
| `verifyTimeoutMs` | `5000` | 是 | 单个播放地址探测超时 |
| `mediaProxy` | `true` | 是 | 客户端播放网关短链，由服务端转发音频；关闭则返回上游直链 |
| `cooldownSeconds` | `300` | 是 | 失败源冷却时间 |
| `failureThreshold` | `3` | 是 | 进入冷却前的连续失败次数 |
| `resolveBudgetMs` | `22000` | 是 | 单次客户端解析的总等待预算 |
| `requestTimeoutMs` | `15000` | 是 | 单个音源请求超时 |
| `maxRecordAgeDays` | `30` | 是 | 处理记录与同步日志保留天数 |

后台运行时配置保存在 SQLite 中，修改后实时生效；数据库初始化时使用上述默认值。Docker Compose 仍保留宿主机 `ADMIN_PASSWORD` 用于首次初始化管理员。

## 本地运行配置

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 直接运行时的监听地址；局域网访问设为 `0.0.0.0` |
| `PORT` | `3000` | 直接运行时端口 |
| `ADMIN_PASSWORD` | 无 | 首次启动创建管理员 `admin`；已有管理员后不覆盖 |
| `DATA_DIR` | `./data` | 数据目录 |
| `INIT_TIMEOUT_MS` | `5000` | 音源脚本初始化超时 |

## 本地开发

```bash
npm install
cp .env.example .env
npm start        # tsx 直接运行 src/http/server.ts
npm run dev      # tsx watch 热重载
npm test         # node:test + tsx
npm run typecheck # nuxt prepare + vue-tsc
npm run build:admin
```

项目使用 TypeScript：后端源码在 `src/**/*.ts`，前端页面和组合式函数为 TS，测试为 `test/**/*.ts`，LX 音源 fixture 仍保留 `.js` 供 vm 直接执行。运行与测试统一通过 `tsx` 加载，无需预编译。

### 目录结构

```text
src/
├── config/       # 环境变量、运行时默认值、平台与音质常量
├── http/         # HTTP 服务、管理 API、静态文件响应
├── gateway/      # 解析调度、自动排序、播放探测、媒体代理、代理脚本
├── lx/           # LX 脚本运行时与 release 同步更新器
├── store/        # SQLite 存储、状态、记录与迁移
└── types.ts      # 后端共享类型
admin/            # Nuxt 管理后台源码（页面、布局、组件、组合式函数）
public/           # 固定入口页与构建后的管理后台静态资源
typings/          # 第三方模块类型声明
test/             # node:test 测试与脚本 fixture
scripts/          # 构建辅助脚本
data/             # 运行时数据（SQLite、脚本快照、自定义音源）
```

本地测试可关闭启动同步：

```bash
SYNC_ON_START=false DATA_DIR=./data PORT=3000 npm start
```

## 致谢

本项目的实现离不开以下开源项目与音源仓库：

- [LX Music（lx-music-desktop）](https://github.com/lyswhut/lx-music-desktop)：LX Music 客户端及其自定义源机制。
- [LX 自定义源开发规范](https://lxmusic.toside.cn/desktop/custom-source)：代理脚本、`EVENT_NAMES` 与请求协议的参考。
- [guoyue2010/lxmusic-](https://github.com/guoyue2010/lxmusic-)：默认自动同步的上游音源 release 仓库。
- 所有上游音源脚本的作者与维护者。本项目只负责调度、探测、故障切换和转发，音源脚本及其接口的版权与可用性归原作者所有。
- 技术栈：[Nuxt](https://nuxt.com/)、[Vue](https://vuejs.org/)、[Element Plus](https://element-plus.org/)、[Node.js](https://nodejs.org/)、[yauzl](https://github.com/thejoshwolfe/yauzl)、[iconv-lite](https://github.com/ashtuchkin/iconv-lite)、[javascript-obfuscator](https://github.com/javascript-obfuscator/javascript-obfuscator)。

感谢以上项目与作者的开源工作。如果上游仓库作者不希望被聚合，请联系删除相关默认配置。

## 说明与免责声明

- v1 只解析播放地址 `musicUrl`，不代理歌词和封面。
- 后台生成的随机音源路由和随机解析接口默认公开；更换随机串后旧路由与旧解析接口立即失效。公网部署建议放在 HTTPS 反向代理后并配置限流。
- 网关只负责调度、故障切换和可选的媒体转发，不破解或绕过任何平台鉴权、会员限制。
- 上游音源脚本的可用性、合法性与使用条款由原作者和对应平台决定；请遵守当地法律法规及平台服务条款。
- 本项目默认仅用于个人自建与学习研究，请勿公开传播管理后台或滥用第三方接口。
