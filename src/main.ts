import { createApp } from 'vue'
import App from './App.vue'
import './style.css'
import './guide.css'
import { guide } from './lib/guide'

createApp(App).directive('guide', guide).mount('#app')
