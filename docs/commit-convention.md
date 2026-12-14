# Git 提交规范

本仓库统一使用 Conventional Commits 提交格式，AI 编码与人工提交均按此填写。提交信息用于 git-cliff 自动生成 `CHANGELOG.md` 与 GitHub Release 更新日志。

## 格式

```
<type>(<scope>): <subject>

<body>

<footer>
```

- `type`：必填，见下表。
- `scope`：可选，影响模块，如 `sync`、`admin`、`updater`、`release`。
- `subject`：必填，祈使句、小写开头、不超过 72 字符、句末不加句号。
- `body`：可选，说明动机与影响，按行折行。
- `footer`：可选，破坏性变更写 `BREAKING CHANGE: <说明>`。

## type 取值

| type | 含义 | 示例 |
| --- | --- | --- |
| `feat` | 新功能 | `feat(sync): 支持按平台指定并发数` |
| `fix` | 修复缺陷 | `fix(admin): 修复反代端口丢失时地址不完整` |
| `perf` | 性能优化 | `perf(resolver): 减少无谓的重复探测` |
| `docs` | 文档变更 | `docs: 补充自动更新说明` |
| `ci` | CI/CD 变更 | `ci: 验证通过后自动打版本标签` |
| `chore` | 构建、依赖或杂项 | `chore(release): v1.0.1` |
| `refactor` | 重构 | `refactor(engine): 拆分版本检查函数` |
| `test` | 测试相关 | `test(updater): 增加标签比较用例` |
| `build` | 构建系统 | `build: 更新构建镜像的 Node 版本` |

## 破坏性变更

在 subject 末尾加 `!`，或在 footer 写明：

```
feat(bili): 变更解析接口返回结构!

BREAKING CHANGE: 解析接口不再返回 `rawUrl` 字段。
```

## 提交命令

使用模板提交：

```bash
git commit -t .gitmessage
```

## 版本发布提交

由 `release.command` 或 CI 生成，统一使用：

```bash
git commit -m "chore(release): v1.0.1"
```
