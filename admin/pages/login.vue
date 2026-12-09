<script setup lang="ts">
definePageMeta({ layout: false })

const auth = useAuth()
const form = reactive({ username: 'lxgateway', password: '' })
const error = ref('')
const busy = ref(false)

const submit = async () => {
  if (!form.username || !form.password) {
    error.value = '请输入用户名和密码'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const result = await auth.login(form.username, form.password)
    if (result.code !== 0) {
      error.value = result.message ?? '登录失败'
      return
    }
    ElMessage.success('登录成功')
    await navigateTo('/')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="login-bg">
    <div class="login-card">
      <div class="login-brand">
        <span class="gateway-logo">LX</span>
        <h1>LX 音源聚合网关</h1>
      </div>
      <p class="login-subtitle">登录后台，管理音源、运行配置与解析记录</p>

      <el-form label-position="top" @submit.prevent="submit">
        <el-form-item label="用户名">
          <el-input
            v-model="form.username"
            size="large"
            autocomplete="username"
            placeholder="lxgateway"
          />
        </el-form-item>
        <el-form-item label="密码">
          <el-input
            v-model="form.password"
            size="large"
            type="password"
            show-password
            autocomplete="current-password"
            placeholder="请输入密码"
            @keyup.enter="submit"
          />
        </el-form-item>
        <el-alert
          v-if="error"
          :title="error"
          type="error"
          show-icon
          :closable="false"
          class="login-alert"
        />
        <el-button
          class="login-submit"
          type="primary"
          size="large"
          native-type="submit"
          :loading="busy"
        >
          登录
        </el-button>
      </el-form>
    </div>
  </div>
</template>

<style scoped>
.login-alert {
  margin-bottom: 16px;
}
</style>
