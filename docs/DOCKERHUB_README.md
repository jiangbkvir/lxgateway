# LX 音源聚合网关

> 一次导入，长期使用。自动同步、优选并切换 LX Music 音源。

**GitHub 开源仓库：** [https://github.com/jiangbkvir/lxgateway](https://github.com/jiangbkvir/lxgateway)

镜像地址：`jiangbkvir/lxgateway:latest`

## 镜像简介

这是一个可自建的 LX Music 音源聚合网关镜像：

- 客户端只需导入一次音源地址，后续音源更新无需重复导入。
- 自动选择可用音源，播放失败时自动切换。
- 自带管理后台，可查看运行状态、管理音源和修改配置。
- 数据保存在本地目录，容器重建或升级镜像后不会丢失。
- 支持挂载 Docker Socket 后，在后台一键拉取新版本并自动更新。

## 快速部署

推荐使用 Docker Compose。

### 1. 创建目录

```bash
mkdir -p lxgateway/data lxgateway/musicScript
cd lxgateway
```

### 2. 创建 `docker-compose.yml`

```yaml
services:
  lxgateway:
    image: jiangbkvir/lxgateway:latest
    container_name: lxgateway
    restart: unless-stopped
    ports:
      - "9530:3000"
    environment:
      # 首次启动时的管理员密码，不设置默认为 lxgateway
      ADMIN_PASSWORD: lxgateway
      # 可选：配置 GitHub Token 可让音源同步更稳定
      # GITHUB_TOKEN: github_pat_xxx
    volumes:
      # 数据库、配置与运行记录
      - ./data:/app/data
      # 音源脚本
      - ./musicScript:/app/data/musicScript
      # 可选：开启后台“立即更新”时需要
      - /var/run/docker.sock:/var/run/docker.sock
```

### 3. 启动服务

```bash
docker compose up -d
```

## 开始使用

1. 打开管理后台：`http://<主机IP>:9530/admin`
2. 默认账号和密码均为 `lxgateway`，首次登录后请及时修改密码。
3. 进入后台「概览」页，复制页面上的音源地址。
4. 打开 LX Music，选择「在线导入音源」，粘贴该地址即可。

> 服务端后续更新或切换音源不会改变已导入的地址，无需在客户端重复导入。

## 常用配置

| 配置项 | 说明 |
| --- | --- |
| `9530:3000` | 访问端口，左侧的 `9530` 可以改成其他空闲端口 |
| `ADMIN_PASSWORD` | 首次启动时创建管理员的密码，默认 `lxgateway` |
| `GITHUB_TOKEN` | 可选，用于提升同步上游音源时的接口额度 |
| `PUBLIC_ORIGIN` | 可选，通常留空；仅在反向代理后需要固定外部访问地址时填写 |
| `./data` | 数据目录，请务必备份并持久化 |
| `./musicScript` | 音源脚本目录，请持久化 |
| `/var/run/docker.sock` | 可选，用于后台一键自动更新；不需要可删除 |

## 更新镜像

手动更新：

```bash
docker compose pull
docker compose up -d
```

如果部署时已挂载 `/var/run/docker.sock`，也可以直接在后台「更新管理」页点击「立即更新」。

升级或重建容器不会影响 `data/` 与 `musicScript/` 中保存的数据。

## 开源地址与反馈

- GitHub 开源仓库：[https://github.com/jiangbkvir/lxgateway](https://github.com/jiangbkvir/lxgateway)
- 问题反馈：[https://github.com/jiangbkvir/lxgateway/issues](https://github.com/jiangbkvir/lxgateway/issues)
- 版本发布记录：[https://github.com/jiangbkvir/lxgateway/releases](https://github.com/jiangbkvir/lxgateway/releases)

欢迎前往 GitHub 查看完整文档、提交问题和参与改进。
