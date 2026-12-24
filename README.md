# lxgateway · LX 音源聚合网关

> 作者：jiangbkvir

一个可自建的 LX Music 自定义源聚合服务。服务端定时拉取
[`guoyue2010/lxmusic-`](https://github.com/guoyue2010/lxmusic-) 的最新 release，解压并识别其中的音源脚本；客户端只需导入一次随机音源地址，之后的音源更新、排序和故障切换都在服务端完成。

> 当前仓库为公共仓库，欢迎提交问题与改进建议。
>
> Docker Hub 镜像页面：[jiangbkvir/lxgateway](https://hub.docker.com/r/jiangbkvir/lxgateway)

## 特性

- **固定音源地址**：客户端只导入一次随机地址，服务端更新音源后客户端无需重新导入。
- **自动同步上游**：启动时与定时拉取上游最新 release，支持后台手动立即同步。
- **脚本持久化**：下载到的音源脚本会另存到独立的 `musicScript/` 目录，不随版本快照清理，容器重建或升级后仍可直接使用。
- **自动排序与故障切换**：按平台维护候选源，根据成功率、耗时和健康评分自动排序；失败自动冷却并切换下一个源。
- **播放可用性探测**：解析结果先做 Range 小样本探测，识别网页、空响应和伪装成音频的内容，减少「接口成功但无法播放」。
- **固定提示音识别**：跳过 ID3/FLAC 标签后对音频正文做指纹；同一平台有 3 首不同歌曲返回完全相同音频时自动拉黑并换源，无法识别（正文不足 4KB）时放行，指纹保留 30 天。
- **可选媒体代理**：由网关转发音频，处理 Referer、UA、Range 和防盗链限制。
- **歌词与封面解析**：内置网易云、QQ、酷狗、酷我、咪咕的歌词与封面接口，其余平台自动用 QQ 音乐搜索兜底；客户端播放页可直接显示滚动歌词和专辑封面。
- **自定义音源**：支持上传 LX 音源脚本，自定义源不会被自动同步任务删除。
- **完整管理后台**：登录、音源管理、运行配置、同步日志、解析处理记录与过期清理。
- **轻量部署**：Node.js + SQLite，Docker 一行启动或 Docker Compose 编排。

## 快速开始

默认账号：`lxgateway` / `lxgateway`，首次登录后请尽快在后台修改密码。

- 管理后台：`http://<主机IP>:9530/admin`
- 音源地址：登录后台「概览」页查看随机路由，形状为 `http://<主机IP>:9530/<随机字符串>`
- 健康检查：`http://<主机IP>:9530/healthz`

在 LX Music 中使用「在线导入音源」，填入后台生成的随机地址。更换路由后旧地址立即失效，客户端需要重新导入；服务端音源更新不会改变该地址。

> **LX 网页版 / lxserver 导入说明**：网页版的「在线导入」由服务端容器发起下载，不是浏览器直连。容器默认只有 IPv4，若网关域名只有 AAAA（IPv6）记录，导入会失败。此时请使用后台概览页的「局域网」地址（例如 `http://192.168.1.119:9530/<随机字符串>`），或先下载音源 JS 后在网页端上传。

### 方式一：Docker 一行启动

镜像同时发布到 Docker Hub 与 GHCR，公共仓库无需登录即可拉取。默认使用 Docker Hub 镜像。

```bash
mkdir -p data musicScript
docker run -d --name lxgateway --restart unless-stopped \
  -p 9530:3000 \
  -e ADMIN_PASSWORD=lxgateway \
  -e GITHUB_TOKEN=${GITHUB_TOKEN:-} \
  -v "$PWD/data:/app/data" \
  -v "$PWD/musicScript:/app/data/musicScript" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  jiangbkvir/lxgateway:latest
```

音源脚本里的地址会按客户端实际访问的 `Host` 自动生成（例如手机访问 `http://192.168.1.119:9530/...`，脚本就使用该地址），无需设置 `PUBLIC_ORIGIN`。

### 方式二：Docker Compose 编排

无需下载源码。新建目录并进入：

```bash
mkdir -p lxgateway
cd lxgateway
mkdir -p data musicScript
```

在同一目录创建 `docker-compose.yml`，内容如下：

```yaml
services:
  lxgateway:
    # 需要基于本地源码构建时取消注释，并保证当前目录有 Dockerfile
    # build: .
    # image: docker.io/jiangbkvir/lxgateway:latest
    image: jiangbkvir/lxgateway:latest
    container_name: lxgateway
    restart: unless-stopped
    ports:
      - "9530:3000"
    environment:
      # Dockerfile 已内置 TZ/HOST/PORT/DATA_DIR/MUSIC_SCRIPT_DIR。
      # PUBLIC_ORIGIN 默认留空：脚本地址按客户端实际访问的 Host 动态生成。
      # 仅当反代无法透传 Host、必须固定对外地址时才取消注释：
      # PUBLIC_ORIGIN: http://<主机IP>:9530
      ADMIN_PASSWORD: ${ADMIN_PASSWORD:-}
      GITHUB_TOKEN: ${GITHUB_TOKEN:-}
    volumes:
      # 数据库、脚本快照、同步记录等全部落在 ./data
      - ./data:/app/data
      # 下载到的音源脚本单独持久化，容器重建或升级后仍可直接使用
      - ./musicScript:/app/data/musicScript
      # 自动更新需要宿主机 Docker socket（后台「更新管理」页使用）
      - /var/run/docker.sock:/var/run/docker.sock
```

然后启动：

```bash
docker compose pull
docker compose up -d
```

可选：在 `.env` 中设置 `ADMIN_PASSWORD=你的密码` 覆盖首次初始化的默认密码；不设置时使用 `lxgateway`。

如果确实基于源码本地构建，取消 `build: .` 注释后执行 `docker compose up -d --build`。

Compose 会把容器的 `0.0.0.0:3000` 映射到宿主机 `9530`，因此可通过宿主机局域网 IP 访问。直接运行 `npm start` 时默认只监听 `127.0.0.1:3000`；需要局域网访问时设置 `HOST=0.0.0.0`。

## 数据持久化

所有需要长期保留的数据都在挂载目录中，容器重建、升级镜像都不会丢失：

```text
data/
├── lxgateway.db        # SQLite：管理员、音源元数据、健康状态、会话、处理记录、同步日志
├── scripts/<release>/  # 按版本保存的解压快照（仅保留当前与上一版本）
└── custom/             # 后台自定义上传的音源脚本

musicScript/
├── .manifest.json      # 由程序维护的文件清单，用于清理已下架脚本
└── <分类>__<文件名>__<名称>.js   # 从 release 下载并持久化的音源脚本
```

- `data/`：数据库与运行数据，直接备份该目录即可。
- `musicScript/`：下载到的音源脚本正文。解析时优先从这里读取，因此即使 `data/scripts` 中的旧版本快照被清理，已下载脚本仍可继续使用。
- 程序只清理 `.manifest.json` 中记录且本次已下架的文件，手动放进 `musicScript/` 的脚本不会被自动任务删除。
- 旧的 `state.json`、`records.ndjson`、`updates.ndjson` 会在 SQLite 初始化迁移成功后删除。

> 提示：如果只用 `-v ./data:/app/data` 而不单独挂载 `musicScript`，脚本会存放在 `data/musicScript` 下，同样能持久化；单独挂载的好处是脚本目录可以独立备份、迁移或人工查看。

## 自动更新

后台「更新管理」页会读取 GitHub Release，与当前镜像的 `APP_VERSION` 比较；页面会展示最新版本的发布说明（更新日志），有新版本时点击「立即更新」即可拉取新镜像并重建容器，无需手动删镜像重拉。

自动更新依赖宿主机的 Docker 守护进程，需要在 Compose 中额外挂载 socket，并保证容器名固定：

```yaml
services:
  lxgateway:
    image: jiangbkvir/lxgateway:latest
    container_name: lxgateway
    restart: unless-stopped
    ports:
      - "9530:3000"
    volumes:
      - ./data:/app/data
      - /var/run/docker.sock:/var/run/docker.sock
```

- 未挂载 Docker socket 时，更新页仍可检查版本，但会提示「不可用」，需要手动更新镜像。
- 更新按当前容器的名称、端口、环境变量、挂载和重启策略重建；建议固定 `container_name`，便于确认和日常运维。
- 更新过程由一次性助手容器完成：重命名并停止旧容器 → 用新镜像创建并启动新容器；失败时自动删除新容器、恢复并启动旧容器。
- 版本号来自 CI 镜像构建参数：发布 `v1.2.3` 标签时镜像标签与 `APP_VERSION` 均为 `1.2.3`；非标签构建为 `0.0.0-dev-<sha>`，不会提示升级。
- 检查版本走网关自身仓库，可用 `GATEWAY_REPO=owner/repo` 覆盖；最近一次版本信息与发布说明、更新记录写入 `data/self-update.json`，自动更新执行日志写入 `data/self-update.log`，容器重建后仍可查看。
- 更新完成后 Compose 可能与实际容器状态短暂不一致，属预期；不要同时执行 `docker compose up -d`，避免与助手容器竞争。

## 工作原理

1. 启动时和每隔「定时同步间隔」小时检查上游最新 release；可在后台关闭启动同步。
2. 下载 release 中的 zip，校验 SHA256，并兼容 UTF-8/GBK 文件名解压。
3. 从 `一般/`、`优质/` 等目录读取 `.js` 脚本，执行初始化并捕获 `inited` 事件，自动记录支持平台、actions、qualitys。
4. 同一批脚本会另存一份到 `musicScript/` 持久化，并更新 `.manifest.json`。
5. 客户端播放时，动态路由返回的混淆脚本把 `{ source, action, info }` 转发到同一动态路由下的解析接口。
6. 服务端按对应平台的音质策略与动态健康评分自动排序；默认开启「始终返回最高可用音质」，优先尝试高档音源并按其最高可用音质请求，关闭后按客户端请求音质优先匹配。首个候选独享短暂窗口，失败后其余候选按延迟错峰并发救场，返回地址先做 Range 小样本探测，确认是音频（或有效播放列表）后才算成功；失败达到阈值后临时冷却，随后自动恢复；成功结果短时缓存。解析响应会同时返回 `requestedQuality` 与 `actualQuality`。
7. 默认开启媒体代理：解析接口返回网关随机短链，由网关带 Range、Referer 和 UA 转发音频，避免上游地址绑定服务端 IP、防盗链或客户端无法直连；短链过期或上游返回网页时，网关会自动重新解析一次；关闭后返回上游直链。

## 管理功能

- 单管理员登录，密码使用 `scrypt` 加盐保存，会话使用 HttpOnly Cookie，管理操作有 CSRF 校验。
- 音源列表：名称、版本、作者、类型（自动导入/自定义）、支持平台、音质、启用状态、健康状态。
- 自动导入与自定义音源统一管理，自定义音源不会被自动同步任务删除。
- 按平台启停、手动测试单个音源；排序完全自动，成功历史与耗时用于动态选择最快可用源。
- 上传自定义 LX 音源脚本，自动识别平台与音质。
- 当前 release、上次同步时间、下次检查时间、立即同步、同步日志；同步日志记录触发类型（自动任务 / 手动同步 / 项目启动），支持一键清空。
- 解析处理记录：请求 ID、平台、客户端来源与 IP、请求与实际音质、歌曲摘要、候选尝试、最终成功源、耗时；顶部统计服务请求、独立 IP、客户端用户、使用音源与来源分布；支持平台/结果/关键词筛选、过期清理和清空。
- 支持在后台修改管理员密码。

### 排序与最快返回

- 排序完全自动；音质匹配、成功率、平均耗时、最近成功时间和健康评分共同参与排序。
- 「始终返回最高可用音质」（`alwaysHighestQuality`，默认开启）：开启后忽略客户端请求音质，优先尝试支持更高音质的音源并按源声明的最高档请求；最高档冷却或失败后自动退到下一档，同档仍按健康度、风险和耗时排序。关闭后按客户端请求音质优先匹配，未命中时沿用就近降级逻辑。
- 成功越稳定、历史耗时越短、最近成功时间越近的源优先级越高。成功过的音源会在后续请求中自动靠前。
- 后台「音源管理」展示的排名与实际解析尝试顺序来自同一套计算；可切换排序音质查看对应排序。
- 解析响应明确返回 `requestedQuality`（客户端请求）与 `actualQuality`（实际返回），服务端控制台、`data/access.log`、后台处理记录和音源管理页都会显示实际音质；后台单源测试仍按所选音质执行，不受该开关影响。
- 「并发竞争候选数」大于 1 时启用救场并发；首个候选的独占窗口按它自己的历史平均耗时动态计算（约 2.5 倍，600ms–4s），失败后其余候选按排序错峰启动，第一个返回可播放 `http(s)` 地址的源胜出；设为 `1` 则严格串行。
- 「后续候选延迟」用于错峰发起救场请求，默认 350ms。
- 「单次解析总预算」限制一次客户端请求最多等待多久，超过后不再启动新候选。
- 相同歌曲的并发解析请求会合并，减少重复上游调用。
- 播放地址校验会读取真实响应体开头（最小 Range 请求，约 2KB）后立即断开；拒绝 403/404、HTML/JSON 网页、空响应、伪装成二进制或空 `Content-Type` 的无效内容。
- 媒体代理在转发前会嗅探第一块响应体；即使上游把过期网页标成 `audio/mpeg` 并返回 HTTP 200，也会识别为网页、刷新播放地址后重试。

### 管理后台

- 管理地址固定为 `/admin/`，菜单导航包含「概览、音源管理、更新管理、处理记录、运行配置」。
- 音源管理页通过单选按钮切换平台，类型筛选区分自动导入与自定义音源。
- 后台为后端直接托管的纯静态页面（`public/admin-ui/`），无需前端构建；深色固定侧栏，移动端抽屉菜单。
- 概览页支持一键复制音源地址、下载音源 JS 与更换路由；复制在不支持剪贴板 API 的环境下会自动降级，仍失败时可手动选中地址。
- 「运行配置」中的「音源脚本加密（混淆）」开关直接控制 `obfuscateSource`，关闭后输出明文脚本便于排查。
- 登录使用 HttpOnly Cookie，后台管理接口支持 CSRF 校验；会话状态保存在 SQLite。

## 运行时配置

以下配置保存在 SQLite 中，可在后台「运行配置」修改，修改后实时生效。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `syncIntervalHours` | `6` | 定时同步间隔（小时） |
| `syncOnStart` | `true` | 启动时立即同步 |
| `sourceName` | `LX 音源聚合网关` | 音源脚本的 `@name`，显示在 LX 客户端音源列表。部署多台网关时请改成不同名称，避免同名音源无法重复导入 |
| `githubApiUrl` | `https://api.github.com/repos/guoyue2010/lxmusic-` | 上游仓库 API 地址，固定不可修改 |
| `githubToken` | 空（首次启动读取 `GITHUB_TOKEN` 环境变量） | GitHub 个人访问令牌，用于提升 release API 配额；保存后同步立即使用，接口只返回掩码 |
| `sourceOrigin` | 空 | 可选兜底地址。留空时按每次请求实际访问的协议、域名和端口动态生成；反代未透传端口时，后台访问会自动记住同域名端口。仅当网关只能通过容器内网或回环地址被访问时才需要手动填写，例如 `https://music.example.com:8888` |
| `lanOrigin` | 空 | 可选局域网地址，供 LX 网页版等由服务器/容器发起导入的场景使用，例如 `http://192.168.1.119:9530`。留空时，用局域网 IP 打开一次后台会自动记录 |
| `downloadProxyTemplate` | 8 个常用代理 | 下载代理，一行一个，支持 `{url}` 占位符，失败时按顺序轮询 |
| `cacheTtlSeconds` | `120` | 播放地址缓存时间 |
| `verifyPlayback` | `true` | 兼容旧配置；播放探测已强制开启且无法关闭。服务端会读取真实音频字节，伪装成 `audio/*` 的 JSON/HTML 会被判失败并自动切换 |
| `verifyTimeoutMs` | `5000` | 单个播放地址探测超时 |
| `mediaProxy` | `true` | 客户端播放网关短链，由服务端转发音频 |
| `alwaysHighestQuality` | `true` | 始终返回最高可用音质；关闭后按客户端请求音质优先匹配。响应、日志与处理记录会同时展示请求音质与实际音质 |
| `cooldownSeconds` | `300` | 失败源冷却时间 |
| `failureThreshold` | `3` | 进入冷却前的连续失败次数 |
| `resolveBudgetMs` | `22000` | 单次客户端解析的总等待预算 |
| `requestTimeoutMs` | `15000` | 单个音源请求超时 |
| `maxRecordAgeDays` | `30` | 处理记录与同步日志保留天数 |

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | Docker: `0.0.0.0` / 本地: `127.0.0.1` | 监听地址；Docker 镜像已内置 `0.0.0.0` |
| `PORT` | `3000` | 监听端口 |
| `PUBLIC_ORIGIN` | 空 | 可选。留空时音源脚本与解析地址按客户端请求的 `Host` / `X-Forwarded-Host` / `X-Forwarded-Proto` 动态推断；仅在必须固定对外地址时设置，如 `https://music.example.com` |
| `TRUST_PROXY` | 空 | 仅信任可信反代时设为 `true`；开启后限流与处理记录统计读取 `X-Forwarded-For`。生成地址会直接采用反代透传的 `X-Forwarded-Proto/Host`，无需开启此项 |
| `ADMIN_PASSWORD` | `lxgateway` | 首次初始化管理员 `lxgateway` 的密码；已有管理员后不覆盖 |
| `GITHUB_TOKEN` | 空 | 可选，GitHub 未认证请求每 IP 限流 60 次/小时，配置后同步更稳定 |
| `DATA_DIR` | `./data` | 数据目录，Docker 中为 `/app/data` |
| `MUSIC_SCRIPT_DIR` | `<DATA_DIR>/musicScript` | 下载音源脚本持久化目录 |
| `INIT_TIMEOUT_MS` | `5000` | 音源脚本初始化超时 |
| `SESSION_TTL_HOURS` | `168` | 后台登录会话有效期 |
| `APP_VERSION` | 由镜像构建写入 | 当前版本号，用于自动更新比较；源码本地运行时回退到 `package.json` |
| `GATEWAY_REPO` | `jiangbkvir/lxgateway` | 自动更新检查所用的 GitHub 仓库，格式 `owner/repo` |
| `GATEWAY_API_URL` | `<GATEWAY_REPO> 对应的 GitHub API` | 覆盖版本检查接口地址，便于自建镜像或镜像仓库 |
| `DOCKER_HOST_SOCKET` | `/var/run/docker.sock` | Docker socket 路径，容器内一般保持默认 |

## CI 与镜像构建

仓库内置 GitHub Actions 工作流 `.github/workflows/docker-publish.yml`：

1. `verify`：运行测试、类型检查和生产依赖安全审计。
2. `build-assets`：打包项目源码产物。
3. `build-image`：单次构建 `linux/amd64` 镜像并上传镜像产物。
4. `push-ghcr` / `push-dockerhub`：复用同一镜像产物，并行推送到 GitHub Container Registry 和 Docker Hub；Docker Hub 推送完成后会自动把 `docs/DOCKERHUB_README.md` 同步为仓库页 README，并更新镜像简介。

Pull Request 只执行验证与构建，不推送镜像。推送到 `main`、推送 `v*.*.*` 标签或手动触发时会推送镜像；标签构建会额外生成语义化版本标签。

默认镜像地址：

- Docker Hub 页面：[jiangbkvir/lxgateway](https://hub.docker.com/r/jiangbkvir/lxgateway)

```text
jiangbkvir/lxgateway:latest
# docker.io/jiangbkvir/lxgateway:latest
ghcr.io/jiangbkvir/lxgateway:latest
```

如需同时推送到 Docker Hub，请在仓库的 `Settings -> Secrets and variables -> Actions` 中添加：

| Secret | 说明 |
| --- | --- |
| `DOCKERHUB_USERNAME` | Docker Hub 用户名，建议使用全小写 |
| `DOCKERHUB_TOKEN` | Docker Hub Access Token，需包含 `Read`、`Write`、`Delete` 权限，用于推送镜像及同步仓库简介/README |

配置完成后，两个目标会同时收到同一组镜像标签；Docker Hub 页面展示的简介与使用说明来自 `docs/DOCKERHUB_README.md`。未配置这些 Secret 时，Docker Hub 推送阶段会明确失败，GHCR 推送不受影响。

本地构建：

```bash
docker build -t lxgateway:local .
```

## 本地开发

```bash
npm install
cp .env.example .env
npm start         # tsx 直接运行 src/http/server.ts
npm run dev       # tsx watch 热重载
npm test          # node:test + tsx
npm run typecheck # tsc --noEmit
```

项目使用 TypeScript：后端源码在 `src/**/*.ts`，测试为 `test/**/*.ts`，LX 音源 fixture 仍保留 `.js` 供 vm 直接执行；管理后台为原生 HTML/CSS/JS，无需编译。

### 目录结构

```text
src/
├── config/       # 环境变量、运行时默认值、平台与音质常量
├── http/         # HTTP 服务、管理 API、静态文件响应
├── gateway/      # 解析调度、自动排序、播放探测、媒体代理、代理脚本
├── lx/           # LX 脚本运行时、release 同步更新器、脚本命名规则
├── store/        # SQLite 存储、状态、记录与迁移
└── types.ts      # 后端共享类型
public/           # 固定入口页与 admin-ui 静态管理后台源码
typings/          # 第三方模块类型声明
test/             # node:test 测试与脚本 fixture
data/             # 运行时数据（SQLite、脚本快照、自定义音源）
musicScript/      # 下载音源的持久化脚本目录
```

## 致谢

本项目的实现离不开以下开源项目与音源仓库：

- [LX Music（lx-music-desktop）](https://github.com/lyswhut/lx-music-desktop)：LX Music 客户端及其自定义源机制。
- [LX 自定义源开发规范](https://lxmusic.toside.cn/desktop/custom-source)：代理脚本、`EVENT_NAMES` 与请求协议的参考。
- [guoyue2010/lxmusic-](https://github.com/guoyue2010/lxmusic-)：默认自动同步的上游音源 release 仓库。
- 所有上游音源脚本的作者与维护者。本项目只负责调度、探测、故障切换和转发，音源脚本及其接口的版权与可用性归原作者所有。
- 技术栈：[Node.js](https://nodejs.org/) + TypeScript/tsx + 原生 HTTP + `node:sqlite`，管理后台为原生 HTML/CSS/JS；依赖 [yauzl](https://github.com/thejoshwolfe/yauzl)、[iconv-lite](https://github.com/ashtuchkin/iconv-lite)、[javascript-obfuscator](https://github.com/javascript-obfuscator/javascript-obfuscator)。

感谢以上项目与作者的开源工作。如果上游仓库作者不希望被聚合，请联系删除相关默认配置。

## 说明与免责声明

- 只解析播放地址 `musicUrl`，不代理歌词和封面。
- 后台生成的随机音源路由和随机解析接口默认公开；更换随机串后旧路由与旧解析接口立即失效。公网部署建议放在 HTTPS 反向代理后并配置限流。
- 网关只负责调度、故障切换和可选的媒体转发，不破解或绕过任何平台鉴权、会员限制。
- 上游音源脚本的可用性、合法性与使用条款由原作者和对应平台决定；请遵守当地法律法规及平台服务条款。
- 本项目默认仅用于个人自建与学习研究，请勿公开传播管理后台或滥用第三方接口。
