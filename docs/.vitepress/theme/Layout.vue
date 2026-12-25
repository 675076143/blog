<script setup>
import DefaultTheme from 'vitepress/theme'
import Comments from './Comments.vue'
const { Layout } = DefaultTheme
</script>
<template>
  <Layout>
    <template #doc-before><a class="back" href="/#posts">← 全部文章</a></template>
    <template #doc-after><Comments /></template>
  </Layout>
</template>
