<script setup>
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useData } from 'vitepress'

const { page, isDark } = useData()
const host = ref(null)
const failed = ref(false)
let observer, iframe, mounted = false
function themeName() { return isDark.value ? 'dark_dimmed' : 'light' }
function syncTheme() {
  iframe?.contentWindow?.postMessage({ giscus: { setConfig: {
    theme: themeName(), reactionsEnabled: true,
  } } }, 'https://giscus.app')
}
function loadComments() {
  if (!mounted || !host.value) return
  observer?.disconnect()
  iframe?.removeEventListener('load', syncTheme)
  iframe = null
  failed.value = false
  host.value.replaceChildren()
  const script = document.createElement('script')
  script.src = 'https://giscus.app/client.js'
  script.async = true
  script.crossOrigin = 'anonymous'
  const config = {
    repo: '675076143/blog', repoId: 'R_kgDONh_fzQ', category: 'General',
    categoryId: 'DIC_kwDONh_fzc4ClmdA', mapping: 'pathname', strict: '0',
    reactionsEnabled: '1', emitMetadata: '0',
    inputPosition: 'top', theme: themeName(), lang: 'zh-CN', loading: 'lazy',
  }
  Object.assign(script.dataset, config)
  script.onerror = () => { if (script.parentNode === host.value) failed.value = true }
  observer = new MutationObserver(() => {
    const frame = host.value?.querySelector('iframe.giscus-frame')
    if (!frame) return
    iframe = frame
    iframe.title = '文章留言与补充'
    iframe.addEventListener('load', syncTheme)
    observer.disconnect()
  })
  observer.observe(host.value, { childList: true, subtree: true })
  host.value.appendChild(script)
}
onMounted(() => { mounted = true; loadComments() })
watch(() => page.value.relativePath, loadComments, { flush: 'post' })
watch(isDark, syncTheme)
onUnmounted(() => {
  mounted = false
  observer?.disconnect()
  iframe?.removeEventListener('load', syncTheme)
})
</script>

<template>
  <section class="geek-comments" aria-label="留言与补充">
    <header class="geek-comments-heading"><div><span>DISCUSSION / 讨论</span><h2>留言与补充</h2></div><span>通过 GitHub 参与讨论</span></header>
    <div ref="host" class="giscus"></div>
    <p v-if="failed" class="comments-error" role="status">评论暂时未能加载。<button type="button" @click="loadComments">重试</button> · <a href="https://github.com/675076143/blog/discussions">前往 GitHub 讨论区 ↗</a></p>
  </section>
</template>

<style scoped>
.geek-comments-heading { display: flex; justify-content: space-between; align-items: end; gap: 18px; padding-bottom: 20px; }
.geek-comments-heading > div > span { font: 11px var(--vp-font-family-mono); color: var(--vp-c-text-2); letter-spacing: .05em; }
.geek-comments-heading h2 { margin-top: 9px; font-size: 22px; line-height: 1.5; font-weight: 500; }
.geek-comments-heading > span { color: var(--vp-c-text-2); font-size: 12px; }
.giscus { min-height: 150px; }
.comments-error { padding: 14px; font-size: 13px; line-height: 1.8; background: var(--vp-c-bg-soft); }
.comments-error button, .comments-error a { color: var(--vp-c-brand-1); text-decoration: underline; }
@media (max-width: 680px) { .geek-comments-heading { align-items: start; flex-direction: column; gap: 8px; } }
</style>
