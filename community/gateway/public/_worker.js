export default {
  fetch(request, env) {
    const url = new URL(request.url)
    if (!['/posts', '/posts/preview', '/posts/rich', '/posts/media', '/reports', '/moderation', '/storage', '/storage/image'].includes(url.pathname) && !url.pathname.startsWith('/media/')) return new Response('Not found', { status: 404 })
    return env.COMMUNITY.fetch(request)
  },
}
