import {
  createContainer,
  inspectContainer,
  removeContainer,
  renameContainer,
  startContainer,
  stopContainer,
} from './docker.js'
import { decodePlan, type UpdatePlan } from './plan.js'
import { appendUpdateLog, updateSelfUpdateState } from './store.js'

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const nowIso = (): string => new Date().toISOString()

function log(level: string, message: string): void {
  appendUpdateLog(level, message)
  console.log(`[self-update] ${message}`)
}

async function runUpdate(plan: UpdatePlan): Promise<void> {
  const config = plan.container
  if (!config) throw new Error('更新计划缺少容器配置')
  let createdId = ''
  try {
    log('info', `更新助手启动：${plan.fromVersion} -> ${plan.toVersion}`)
    // 留出时间让后台先把响应返回给浏览器，再停止旧容器。
    await sleep(2500)
    log('info', `重命名旧容器 ${plan.target} -> ${plan.oldName}`)
    await renameContainer(plan.oldContainerId, plan.oldName)
    log('info', '停止旧容器')
    await stopContainer(plan.oldContainerId, 20).catch((error) => {
      log('warn', `停止旧容器失败（继续）：${error instanceof Error ? error.message : String(error)}`)
    })
    log('info', `创建新容器 ${plan.target}（镜像 ${plan.image}）`)
    const created = await createContainer({ name: plan.target, image: plan.image, ...config })
    createdId = created.id
    log('info', '启动新容器')
    await startContainer(createdId)
    await sleep(4000)
    const state = await inspectContainer(createdId)
    const restartCount = Number(state.State?.RestartCount ?? 0)
    if (!state.State?.Running || restartCount > 0) {
      throw new Error(`新容器未能稳定运行（状态：${state.State?.Status ?? 'unknown'}，重启 ${restartCount} 次）`)
    }
    await updateSelfUpdateState((draft) => {
      draft.inProgress = null
      draft.lastSuccess = nowIso()
      draft.lastError = null
      draft.history.push({
        time: nowIso(),
        fromVersion: plan.fromVersion,
        toVersion: plan.toVersion,
        fromImage: null,
        toImage: plan.image,
        ok: true,
        error: null,
        rolledBack: false,
      })
      draft.history = draft.history.slice(-20)
    })
    log('info', '更新完成，新容器已启动')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log('error', `更新失败：${message}，开始回滚`)
    if (createdId) await removeContainer(createdId, true).catch(() => {})
    await stopContainer(plan.oldContainerId, 20).catch(() => {})
    await renameContainer(plan.oldContainerId, plan.target).catch(() => {})
    await startContainer(plan.oldContainerId).catch(() => {})
    await updateSelfUpdateState((draft) => {
      draft.inProgress = null
      draft.lastError = message
      draft.history.push({
        time: nowIso(),
        fromVersion: plan.fromVersion,
        toVersion: plan.toVersion,
        fromImage: null,
        toImage: plan.image,
        ok: false,
        error: message,
        rolledBack: true,
      })
      draft.history = draft.history.slice(-20)
    })
  }
}

async function runRollback(plan: UpdatePlan): Promise<void> {
  try {
    log('info', `回滚助手启动：${plan.toVersion} -> ${plan.fromVersion}`)
    await sleep(2500)
    log('info', `停止当前容器 ${plan.target}`)
    const distinct = Boolean(plan.currentContainerId && plan.currentContainerId !== plan.oldContainerId)
    if (distinct && plan.currentContainerId) await stopContainer(plan.currentContainerId, 20).catch(() => {})
    if (distinct && plan.currentContainerId) {
      await renameContainer(plan.currentContainerId, `${plan.target}-rollback-${Date.now()}`).catch(() => {})
    }
    log('info', `旧容器恢复名称 ${plan.target}`)
    await renameContainer(plan.oldContainerId, plan.target)
    await startContainer(plan.oldContainerId)
    await updateSelfUpdateState((draft) => {
      draft.inProgress = null
      draft.lastError = null
      draft.history.push({
        time: nowIso(),
        fromVersion: plan.toVersion,
        toVersion: plan.fromVersion,
        fromImage: null,
        toImage: null,
        ok: true,
        error: null,
        rolledBack: true,
      })
      draft.history = draft.history.slice(-20)
    })
    log('info', '回滚完成')
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log('error', `回滚失败：${message}`)
    await updateSelfUpdateState((draft) => {
      draft.inProgress = null
      draft.lastError = message
    })
  }
}

async function main(): Promise<void> {
  const raw = String(process.env.SELF_UPDATE_PLAN ?? '').trim()
  if (!raw) {
    console.error('[self-update] 缺少 SELF_UPDATE_PLAN，无法执行')
    process.exit(1)
  }
  let plan: UpdatePlan
  try {
    plan = decodePlan(raw)
  } catch (error) {
    console.error(`[self-update] 更新计划解析失败：${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
  if (plan.mode === 'rollback') await runRollback(plan)
  else await runUpdate(plan)
  process.exit(0)
}

void main()
