<script setup>
import { computed, ref } from 'vue'
import { useData } from 'vitepress'
import { data } from './posts.data.mjs'
import { postEntries } from './postEntries.js'

const { theme } = useData()
const groups = theme.value.collections
const posts = postEntries(groups, data)
const featured = posts.find(p => p.link.endsWith('/laravel-queue-from-horizon-to-conductor'))
const category = ref('')
const expanded = ref(false)
const filtered = computed(() => category.value ? posts.filter(p => p.category === category.value) : posts)
const visible = computed(() => expanded.value ? filtered.value : filtered.value.filter(p => category.value || p !== featured).slice(0, 6))
const names = { Programming: '编程', Network: '网络', 'Self-host': '自托管', World: '其他', Linux: 'Linux' }
// 12 月 16–23 日，每日 09–21 时平均工作集，单位 GiB
const memory = [117.2,96.5,44.6,25,24.7,17.6,17.1,10.6]
const focus = ref(7)
const height = value => value * 1.32
</script>

<template>
  <main class="journal" id="posts">
    <h1>文章</h1>
    <nav class="tabs" aria-label="文章分类">
      <button v-for="key in ['',...Object.keys(names)]" :key="key"
        :aria-pressed="category===key" @click="category=key; expanded=false">
        {{ names[key] || '全部' }}
      </button>
    </nav>
    <section v-if="!category && !expanded" class="feature">
      <a :href="featured.link">
        <small>2026.12.25　 /　 Laravel</small>
        <h2>🚀 从 Laravel Horizon 到 Conductor</h2>
        <p>队列消费者的平均内存占用降低了 91%</p>
        <span>阅读文章 <i>→</i></span>
      </a>
      <figure @mouseleave="focus=7">
        <svg viewBox="0 0 420 268" aria-label="12 月 16 至 23 日每日平均内存占用" role="group">
          <defs>
            <radialGradient id="fade"><stop stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient>
            <mask id="grid"><rect width="420" height="268" fill="url(#fade)"/></mask>
          </defs>
          <g mask="url(#grid)" stroke="currentColor" opacity=".22" stroke-width=".7">
            <path v-for="n in 30" :key="n" :d="'M-50 '+(n*15-235)+'l540 180 M-50 '+(n*15-50)+'l540 -180'"/>
          </g>
          <g v-for="(v,i) in memory" :key="i" :transform="'translate('+(40+i*44)+' '+(179+i*7)+')'"
            :class="{active:focus===i}" class="column" @pointerenter="focus=i" @click="focus=i"
            tabindex="0" @focus="focus=i" :aria-label="'12月'+(16+i)+'日 '+v+' GiB'">
            <path :d="'M0 0l32 11v-'+height(v)+'l-32 -11Z'" class="front"/>
            <path :d="'M32 11l51 -17v-'+height(v)+'l-51 17Z'" class="side"/>
            <path :transform="'translate(0 -'+height(v)+')'" d="M0 0l51 -17 32 11 -51 17Z" class="top"/>
          </g>
          <text x="390" y="46" text-anchor="end">12.{{16+focus}}　/　{{memory[focus].toFixed(1)}} GiB</text>
        </svg>
        <figcaption>每日平均内存占用 · 12 月 16–23 日</figcaption>
      </figure>
    </section>
    <a class="row" v-for="post in visible" :key="post.link" :href="post.link">
      <time>{{post.date.replaceAll('-', '.')}}</time><span>{{post.text}}</span><small>{{names[post.category]}}</small>
    </a>
    <button v-if="filtered.length>6" class="more" @click="expanded=!expanded">{{ expanded ? '收起 ↑' : '全部 '+filtered.length+' 篇 ↓' }}</button>
    <footer><a href="https://github.com/675076143/Laravel-Conductor">Laravel Conductor ↗</a><a href="#">返回顶部 ↑</a></footer>
  </main>
</template>
