import type { ContainerConfig } from './docker.js'

export interface UpdatePlan {
  mode: 'update' | 'rollback'
  target: string
  oldContainerId: string
  oldName: string
  currentContainerId?: string
  image: string
  fromVersion: string
  toVersion: string
  createdAt: string
  container?: Omit<ContainerConfig, 'name' | 'image'>
}

export function encodePlan(plan: UpdatePlan): string {
  return Buffer.from(JSON.stringify(plan), 'utf8').toString('base64')
}

export function decodePlan(raw: string): UpdatePlan {
  return JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as UpdatePlan
}
