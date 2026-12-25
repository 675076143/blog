import DefaultTheme from 'vitepress/theme'
import Layout from './Layout.vue'
import BlogHome from './BlogHome.vue'
import './robin.css'

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    app.component('BlogHome', BlogHome)
  },
}
