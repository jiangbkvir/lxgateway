<script setup lang="ts">
import {
  DataLine,
  Files,
  Refresh,
  List,
  Setting,
  Fold,
  Expand,
  Key,
  SwitchButton,
} from '@element-plus/icons-vue'

const route = useRoute()
const auth = useAuth()
const drawer = ref(false)
const menu = [
  { path: '/', label: '概览', icon: DataLine },
  { path: '/sources', label: '音源管理', icon: Files },
  { path: '/updates', label: '更新管理', icon: Refresh },
  { path: '/records', label: '处理记录', icon: List },
  { path: '/config', label: '运行配置', icon: Setting },
]

const currentTitle = computed(
  () => menu.find(item => item.path === route.path)?.label ?? 'LX 音源聚合网关',
)

const navigate = (path: string): void => {
  drawer.value = false
  navigateTo(path)
}

onMounted(async () => {
  await auth.initialize()
  if (!auth.loggedIn.value) await navigateTo('/login')
})
</script>

<template>
  <el-container class="gateway-shell">
    <el-aside class="gateway-aside" width="248px">
      <div class="gateway-brand">
        <span class="gateway-logo">LX</span>
        <div>
          <strong>音源聚合网关</strong>
          <small>ADMIN CONSOLE</small>
        </div>
      </div>

      <el-menu
        :default-active="route.path"
        class="gateway-menu"
        @select="navigate"
      >
        <el-menu-item v-for="item in menu" :key="item.path" :index="item.path">
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
        </el-menu-item>
      </el-menu>

      <div class="gateway-aside-footer">
        <el-button text class="aside-action" @click="auth.changePassword()">
          <el-icon><Key /></el-icon><span>修改密码</span>
        </el-button>
        <el-button text class="aside-action" @click="auth.logout()">
          <el-icon><SwitchButton /></el-icon><span>退出登录</span>
        </el-button>
      </div>
    </el-aside>

    <el-container class="gateway-main">
      <el-header class="gateway-header">
        <div class="header-title">
          <el-button
            class="mobile-menu"
            text
            :icon="Expand"
            @click="drawer = true"
          />
          <div>
            <h1>{{ currentTitle }}</h1>
            <p>服务端统一调度 · 客户端一次导入</p>
          </div>
        </div>
        <el-tag type="success" effect="dark" round>服务运行中</el-tag>
      </el-header>

      <el-main class="gateway-content">
        <slot />
      </el-main>
    </el-container>
  </el-container>

  <el-drawer
    v-model="drawer"
    direction="ltr"
    size="78%"
    class="gateway-drawer"
  >
    <template #header>
      <div class="gateway-brand drawer-brand">
        <span class="gateway-logo">LX</span>
        <strong>音源聚合网关</strong>
      </div>
    </template>
    <el-menu
      :default-active="route.path"
      class="gateway-menu"
      @select="navigate"
    >
      <el-menu-item v-for="item in menu" :key="item.path" :index="item.path">
        <el-icon><component :is="item.icon" /></el-icon>
        <span>{{ item.label }}</span>
      </el-menu-item>
    </el-menu>
    <div class="drawer-actions">
      <el-button text @click="auth.changePassword()">
        <el-icon><Key /></el-icon>修改密码
      </el-button>
      <el-button text @click="auth.logout()">
        <el-icon><SwitchButton /></el-icon>退出登录
      </el-button>
    </div>
  </el-drawer>
</template>
