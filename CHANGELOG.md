
## Unreleased

### Features


- (records) 添加处理记录来源与统计卡片

## v1.0.7 - 2026-12-21

### Bug Fixes


- (source) 将音源脚本主页改为 GitHub 仓库地址


### Release


- (release) V1.0.7

## v1.0.6 - 2026-12-14

### Bug Fixes


- (admin) 在系统更新页展示并持久化版本更新日志


### Release


- (release) V1.0.6

## v1.0.5 - 2026-12-14

### CI/CD


- (release) 发布记录合并区间 Git 提交


### Documentation


- (deploy) 初始 compose 增加 Docker socket 挂载


### Features


- (gateway) 支持始终返回最高音质并展示实际音质


### Release


- (release) V1.0.5

## v1.0.4 - 2026-12-14

### Features


- (admin) 添加关于页面与仓库入口


### Release


- (release) V1.0.4

## v1.0.3 - 2026-12-14

### Release


- (release) V1.0.3

## v1.0.2 - 2026-12-14

### Bug Fixes


- (self-update) 按挂载目标去重避免重复挂载点


### Release


- (release) V1.0.2

## v1.0.1 - 2026-12-14

### Bug Fixes


- (release) 修复脚本中紧跟中文标点的变量引用


### CI/CD


- 自动打 tag 后通过 workflow_dispatch 触发构建

- 增加自动发版配置与本地发布脚本


### Release


- (release) V1.0.1

## v1.0.0 - 2026-12-14

### Bug Fixes


- 完善反代配置与运行优化

- 强制校验播放地址真实可听

- 更新代理脚本测试，确保正确匹配解析地址

- 自动识别反代端口并生成正确解析地址

- 音源脚本地址按客户端实际访问来源动态生成

- 反代丢失端口时自动补全音源地址

- 识别并拦截平台固定提示音音频


### CI/CD


- 测试前先构建管理后台静态资源

- 拆分镜像构建与双仓库推送流程

- 修复验证阶段缺少后台静态资源

- 验证通过后按 package.json 版本自动打 tag


### Documentation


- README 直接给出完整 compose 配置，无需下载源码

- 默认使用 Docker Hub 短镜像名


### Features


- 初始化 LX 音源聚合网关

- 搜索引擎聚合与作者统一，接入 Docker CI 自动构建镜像

- 音源脚本独立目录持久化并重写部署文档

- 支持后台配置 GitHub Token

- 添加源地址和解析地址支持，更新相关接口和测试

- 后台配置对外访问来源地址

- 首次登录提示配置访问来源地址

- 支持配置音源混淆并下载音源脚本

- 自动检测并保存访问来源地址到数据库

- 后台静态化，支持歌词封面解析并修复连接中断

- 支持编辑音源名称，避免多网关重名

- 首页直接编辑音源名称

- 记录并展示局域网导入地址

- Implement self-update engine with Docker integration


