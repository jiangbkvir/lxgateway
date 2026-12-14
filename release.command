#!/usr/bin/env bash
#
# 发布脚本：修改版本号 -> 生成 CHANGELOG -> 提交推送 main -> 由 CI 自动打 tag 并发布
#
# 用法：
#   ./release.command              # 默认 patch 递增
#   ./release.command minor        # minor 递增
#   ./release.command major        # major 递增
#   ./release.command --dry-run    # 只检查与演练，不产生任何变更
#
set -euo pipefail

cd "$(dirname "$0")"

DRY_RUN=0
LEVEL="patch"
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    patch|minor|major) LEVEL="$arg" ;;
    *) echo "未知参数：$arg（支持 patch|minor|major|--dry-run）" >&2; exit 1 ;;
  esac
done

say() { echo "[release] $*"; }
run() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    say "DRY-RUN，跳过执行：$*"
  else
    "$@"
  fi
}

say "==> 检查工具与认证"
command -v node >/dev/null || { echo "缺少 node" >&2; exit 1; }
command -v npm >/dev/null || { echo "缺少 npm" >&2; exit 1; }
command -v git >/dev/null || { echo "缺少 git" >&2; exit 1; }
if [[ "$DRY_RUN" -eq 0 ]]; then
  command -v gh >/dev/null || { echo "缺少 gh（用于打印 CI 链接）" >&2; exit 1; }
fi

say "==> 检查远端与本地状态"
git fetch --tags origin >/dev/null 2>&1 || true
if [[ -n "$(git status --porcelain)" ]]; then
  echo "工作区有未提交变更，请先提交或暂存后再发布" >&2
  git status --short >&2
  exit 1
fi
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [[ "$BRANCH" != "main" ]]; then
  echo "当前分支为 ${BRANCH}，发布仅允许在 main 上进行" >&2
  exit 1
fi

say "==> 对比版本号"
CURRENT="$(node -p "require('./package.json').version")"
LATEST_TAG="$(git tag -l 'v*' --sort=-v:refname | head -1 || true)"
LATEST_VERSION="${LATEST_TAG#v}"
if [[ -z "$LATEST_VERSION" ]]; then
  say "远端尚无版本标签，将以当前版本 $CURRENT 作为首个发布版本"
  TARGET_VERSION="$CURRENT"
else
  say "当前 package.json 版本：${CURRENT}；最新标签版本：${LATEST_VERSION}"
  if [[ "$CURRENT" != "$LATEST_VERSION" ]] && [[ "$(printf '%s\n%s\n' "$CURRENT" "$LATEST_VERSION" | sort -V | tail -1)" == "$CURRENT" ]]; then
    say "版本 ${CURRENT} 已高于最新标签 ${LATEST_VERSION}，直接使用"
    TARGET_VERSION="$CURRENT"
  elif [[ "$CURRENT" == "$LATEST_VERSION" ]]; then
    say "版本未变化（均为 ${CURRENT}），执行 ${LEVEL} 递增"
    TARGET_VERSION=""
  else
    echo "package.json 版本 ${CURRENT} 低于最新标签 ${LATEST_VERSION}，请先提升 package.json 版本" >&2
    exit 1
  fi
fi

if [[ -z "$TARGET_VERSION" ]]; then
  say "==> 递增版本号（${LEVEL}）"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    TARGET_VERSION="$(node -e "
      const v = require('./package.json').version.split('.').map(Number);
      const level = '$LEVEL';
      if (level === 'major') { v[0] += 1; v[1] = 0; v[2] = 0; }
      else if (level === 'minor') { v[1] += 1; v[2] = 0; }
      else { v[2] += 1; }
      console.log(v.join('.'));
    ")"
    say "DRY-RUN，将执行：npm version $LEVEL --no-git-tag-version"
  else
    npm version "$LEVEL" --no-git-tag-version
    TARGET_VERSION="$(node -p "require('./package.json').version")"
  fi
fi
say "目标版本：v$TARGET_VERSION"

if git tag -l "v$TARGET_VERSION" | grep -q .; then
  echo "标签 v$TARGET_VERSION 已存在，请提升 package.json 版本" >&2
  exit 1
fi

say "==> 生成 CHANGELOG.md"
run npx -y git-cliff@2 -o CHANGELOG.md

say "==> 提交并推送"
if [[ "$DRY_RUN" -eq 1 ]]; then
  say "DRY-RUN，将执行提交：chore(release): v$TARGET_VERSION"
  say "DRY-RUN，将执行推送：git push origin main"
else
  git add package.json package-lock.json CHANGELOG.md
  git commit -m "chore(release): v$TARGET_VERSION"
  git push origin main
  say "==> 已推送，查看 CI 进度："
  gh run list --workflow=docker-publish.yml --limit 1
fi

say "==> 完成。tag、镜像与 GitHub Release 由 CI 自动完成"
